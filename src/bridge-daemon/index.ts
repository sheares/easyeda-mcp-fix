/**
 * EasyEDA bridge daemon (thin-client architecture).
 *
 * Runs as a long-lived process shared by all MCP server instances on the
 * machine. Owns one WebSocket server (for browser-side EasyEDA extensions)
 * and one Unix domain socket server (for MCP server clients).
 *
 * The daemon is the source of truth for the tool surface. MCP servers are
 * thin proxies: on connect they call list_tools, register each via the MCP
 * SDK, and forward call_tool over the UDS. On daemon restart, the MCP server
 * reconnects, re-fetches, diffs, and fires notifications/tools/list_changed
 * for the agent to pick up.
 *
 * Singleton: only one daemon per state directory; second start exits 0.
 * Idle exit: shuts down N seconds after the last MCP client disconnects
 * (default 5s; set EDA_BRIDGE_IDLE_EXIT_SEC=0 for immediate, large number to
 * effectively disable).
 */
import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'http';
import { createServer as createNetServer, type Socket as NetSocket } from 'node:net';
import { mkdir, unlink, writeFile, chmod } from 'node:fs/promises';
import { statSync, fstatSync, copyFileSync, ftruncateSync, mkdirSync, chmodSync, writeFileSync } from 'node:fs';
import { dirname, join as joinPath } from 'node:path';
import { createConnection } from 'node:net';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
	socketPath,
	usesNamedPipe,
	pidPath,
	logPath,
	stateDir,
	wsPort,
	wsTokenPath,
	wsTokenMirrorPath,
	edaAppDataBase,
	edaAppNameFromUserAgent,
	idleExitSeconds,
	extensionRequestTimeoutMs,
	type ClientToDaemon,
	type DaemonToClient,
} from './protocol';
import type { InstanceInfo, ToolContext } from './types';
import { ToolRegistry } from './registry';
import { createRequestIdGenerator } from './request-id';
import { AUTH_SCHEME_HMAC_V1, extMacMessage, daemonMacMessage } from './auth-mac';

// QA 2026-08-23 Major 1: injected by esbuild (config/esbuild.prod.ts) from
// package.json, same define the MCP proxy uses. The daemon outlives rebuilds
// (it idle-exits only when the last MCP client disconnects), so the version
// that is actually resident must be observable from server_info.
declare const __EASYEDA_MCP_VERSION__: string | undefined;
const DAEMON_VERSION =
	typeof __EASYEDA_MCP_VERSION__ !== 'undefined' && __EASYEDA_MCP_VERSION__ ? __EASYEDA_MCP_VERSION__ : '0.0.0-dev';

const ALLOWED_ORIGIN_PATTERNS = [
	/^https?:\/\/([a-z0-9-]+\.)*easyeda\.com(:\d+)?$/,
	/^https?:\/\/([a-z0-9-]+\.)*lceda\.cn(:\d+)?$/,
	// EasyEDA Pro desktop app (Electron). Renderer is loaded from the fake
	// scheme/host https://client (visible as `https_client_0.indexeddb` in
	// ~/.config/EasyEDA-Pro/cache.arm64.3/IndexedDB/). The UA is identifiable
	// (`EasyEDAPro/<version> ... Electron/<version>`) but we can't see UAs in
	// verifyClient cheaply; the bare `https://client` origin is a hardcoded
	// Electron-only string with no path/port, so accepting it exactly is safe.
	/^https:\/\/client$/,
];

function isAllowedOrigin(origin: string | undefined): boolean {
	if (!origin) return false;
	if (process.env.EDA_WS_ALLOW_ALL_ORIGINS === '1') return true;
	return ALLOWED_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));
}

// -----------------------------------------------------------------------------
// WS auth (C4). The WS port is localhost-only and Origin-checked, but a local
// process can set any Origin header, so Origin alone cannot distinguish a real
// EasyEDA extension from a fake one. The daemon writes a per-run random token
// (0600, inside the 0700 state dir) and challenges every new connection to
// read it back: only a process running as the same user can. The extension
// answers via eda.sys_FileSystem.readFileFromFileSystem, which only exists in
// the desktop client and requires the extension's external interaction
// permission, so the default policy tolerates a connection that CANNOT read
// the token (Origin-only trust, the pre-C4 status quo) while always closing
// one that answers with a WRONG token. Set EDA_WS_AUTH=require to refuse any
// connection that does not prove token knowledge (hardened; breaks the
// browser web app and desktop installs without the permission enabled).
// -----------------------------------------------------------------------------
const WS_AUTH_REQUIRED = process.env.EDA_WS_AUTH === 'require';
const WS_AUTH_TIMEOUT_MS = 15_000;
let wsAuthToken: string | null = null;

// Token mirrors for EasyEDA 4.1's file-read sandbox (protocol.ts explains).
// Written for each EasyEDA app data folder that exists, rewritten before every
// challenge (EasyEDA may clear its cache), removed at shutdown.
const wsTokenMirrors = new Set<string>();

// Synchronous on purpose: it runs inside the WS connection handler, and the
// challenge must still go out before the extension is registered (the
// extension holds requests that follow a challenge until it has a verdict).
function writeTokenMirror(appName: string): string | undefined {
	const base = edaAppDataBase();
	if (!base || !wsAuthToken) return undefined;
	const appDir = joinPath(base, appName);
	try {
		if (!statSync(appDir).isDirectory()) return undefined;
	} catch {
		return undefined; // EasyEDA (this edition) is not installed for this user
	}
	const mirror = wsTokenMirrorPath(appDir);
	try {
		mkdirSync(dirname(mirror), { recursive: true, mode: 0o700 });
		chmodSync(dirname(mirror), 0o700);
		writeFileSync(mirror, wsAuthToken, { mode: 0o600 });
		chmodSync(mirror, 0o600);
		wsTokenMirrors.add(mirror);
		return mirror;
	} catch (err) {
		log(`Could not write the ws-token mirror ${mirror}:`, err);
		return undefined;
	}
}

function tokenMatches(candidate: string): boolean {
	if (!wsAuthToken) return false;
	// Hash both sides to fixed length so timingSafeEqual is applicable and the
	// comparison leaks nothing about where the strings diverge.
	const a = createHash('sha256').update(candidate).digest();
	const b = createHash('sha256').update(wsAuthToken).digest();
	return timingSafeEqual(a, b);
}

/**
 * Parsed extension auth answer. Three shapes:
 *   - hmac (D1, hmac-v1): the extension proves token knowledge with an HMAC
 *     over the challenge nonces; the raw token never crosses the wire.
 *   - legacy token string: an older .eext answering with the raw token.
 *     Kept so a new daemon still authenticates a not-yet-reinstalled
 *     extension.
 *   - legacy null: "could not read the token file" (browser build, or the
 *     external interaction permission is off).
 * undefined = not an auth message at all.
 */
type ParsedAuthAnswer =
	| { kind: 'hmac'; clientNonce: string; mac: string }
	| { kind: 'legacy'; token: string | null }
	| undefined;

function tryParseAuthAnswer(raw: string): ParsedAuthAnswer {
	try {
		const msg = JSON.parse(raw);
		if (msg?.type !== 'auth') return undefined;
		const d = msg?.data ?? {};
		if (d.scheme === AUTH_SCHEME_HMAC_V1 && typeof d.clientNonce === 'string' && typeof d.mac === 'string') {
			return { kind: 'hmac', clientNonce: d.clientNonce, mac: d.mac };
		}
		return { kind: 'legacy', token: typeof d.token === 'string' ? d.token : null };
	} catch {
		return undefined;
	}
}

function hmacHex(token: string, message: string): string {
	return createHmac('sha256', token).update(message).digest('hex');
}

/** Constant-time hex MAC comparison (hash both sides to fixed length first). */
function macMatches(expectedHex: string, candidateHex: string): boolean {
	const a = createHash('sha256').update(candidateHex).digest();
	const b = createHash('sha256').update(expectedHex).digest();
	return timingSafeEqual(a, b);
}

// Timeout for a single extension RPC round-trip. Multi-page netlist queries
// on Board 3-sized schematics can exceed the default; override with
// EDA_REQUEST_TIMEOUT_MS (or the EASYEDA_ alias) to raise. Parsing lives in
// protocol.ts so the MCP-server proxy sizes its timeout from the same value.
const EXTENSION_REQUEST_TIMEOUT_MS = extensionRequestTimeoutMs();

interface Extension {
	ws: WebSocket;
	info: InstanceInfo;
}

interface McpClient {
	id: string;
	sock: NetSocket;
	buffer: string;
}

interface PendingExtensionRequest {
	resolve: (result: unknown) => void;
	reject: (err: Error) => void;
	timer: ReturnType<typeof setTimeout>;
	instanceId: string;
	// The exact socket the request went out on. Responses are only accepted
	// from this socket, and disconnect-rejection only applies to this socket's
	// pendings — so a reconnect with the same instanceId can't spoof or wipe
	// requests that belong to another connection.
	ws: WebSocket;
}

const extensions = new Map<string, Extension>(); // instanceId → Extension
const clients = new Map<string, McpClient>(); // clientId → McpClient
const pendingExtRequests = new Map<string, PendingExtensionRequest>(); // internalId → pending

// Per-run request id generator; see request-id.ts for the disjoint-prefix
// rationale. 24 bits of entropy = negligible collision risk across a
// machine's daemon runs, and stays readable in log lines.
const nextExtRequestId = createRequestIdGenerator(randomBytes(3).toString('hex'));

let idleExitTimer: ReturnType<typeof setTimeout> | null = null;

// D6 follow-up (QA 2026-08-23 Minor 4): spawn.ts rotates bridge.log only when
// it starts a daemon, and a daemon can stay resident for weeks, so also
// rotate from inside. Our stdout/stderr ARE the log file (spawn.ts opens it
// O_APPEND and hands us the fd), so copy-and-truncate works: copy to .1,
// ftruncate our own fd 2 to zero, and O_APPEND carries on from offset 0.
// Only when fd 2 really is that file (not a tty or a test pipe); best-effort.
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const LOG_ROTATE_CHECK_EVERY = 256;
let logCallsSinceCheck = 0;

function maybeRotateLogInPlace(): void {
	if (++logCallsSinceCheck < LOG_ROTATE_CHECK_EVERY) return;
	logCallsSinceCheck = 0;
	try {
		const path = logPath();
		const onDisk = statSync(path);
		if (onDisk.size <= LOG_ROTATE_BYTES) return;
		const ours = fstatSync(2);
		if (ours.ino !== onDisk.ino || ours.dev !== onDisk.dev) return;
		copyFileSync(path, `${path}.1`);
		ftruncateSync(2, 0);
		console.error(`[${new Date().toISOString()}] [daemon] bridge.log rotated in place (${onDisk.size} bytes moved to bridge.log.1)`);
	} catch {
		// Missing file, permissions, or a platform without O_APPEND semantics
		// on truncate: spawn-time rotation still bounds the next run.
	}
}

function log(...args: unknown[]): void {
	const ts = new Date().toISOString();
	console.error(`[${ts}] [daemon]`, ...args);
	maybeRotateLogInPlace();
}

// -----------------------------------------------------------------------------
// Tool context: how tool handlers reach the rest of the world.
// -----------------------------------------------------------------------------

function snapshotInstances(): InstanceInfo[] {
	return Array.from(extensions.values())
		.map((e) => ({ ...e.info }))
		.sort((a, b) => b.connectedAt - a.connectedAt);
}

function formatInstanceList(instances: InstanceInfo[]): string {
	return instances
		.map((info) => {
			const parts = [`  - ${info.instanceId}`];
			if (info.projectName) parts.push(`project: "${info.projectName}"`);
			if (info.currentDocument) {
				parts.push(`active: "${info.currentDocument}" (${info.documentType || 'unknown'})`);
			}
			return parts.join(' | ');
		})
		.join('\n');
}

function resolveExtension(instanceId: string | undefined): Extension {
	if (instanceId) {
		const ext = extensions.get(instanceId);
		if (!ext || ext.ws.readyState !== WebSocket.OPEN) {
			const available = snapshotInstances();
			const listText = available.length > 0
				? `\n\nConnected instances:\n${formatInstanceList(available)}`
				: '\n\nNo instances are currently connected.';
			throw new Error(`Instance "${instanceId}" is not connected.${listText}`);
		}
		return ext;
	}

	if (extensions.size === 0) {
		throw new Error('EDA Pro Extension is not connected. Please open EDA Pro and click "Connect Claude" first.');
	}
	if (extensions.size === 1) {
		const [, only] = extensions.entries().next().value!;
		if (only.ws.readyState !== WebSocket.OPEN) {
			throw new Error('EDA Pro Extension is not connected. Please open EDA Pro and click "Connect Claude" first.');
		}
		return only;
	}
	throw new Error(
		`Multiple EasyEDA instances are connected. Specify instance_id to choose one.\n\nConnected instances:\n${formatInstanceList(snapshotInstances())}\n\nUse list_instances for full details, or pass the instance_id of the instance you want to interact with.`,
	);
}

function sendToExtensionRaw(ext: Extension, method: string, params: Record<string, unknown>): Promise<unknown> {
	const id = nextExtRequestId();
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			pendingExtRequests.delete(id);
			reject(new Error(`Request timed out after ${EXTENSION_REQUEST_TIMEOUT_MS}ms: ${method}`));
		}, EXTENSION_REQUEST_TIMEOUT_MS);
		pendingExtRequests.set(id, { resolve, reject, timer, instanceId: ext.info.instanceId, ws: ext.ws });
		try {
			ext.ws.send(JSON.stringify({ id, method, params }));
		} catch (err) {
			clearTimeout(timer);
			pendingExtRequests.delete(id);
			reject(err as Error);
		}
	});
}

const toolContext: ToolContext = {
	async sendToExtension(method, params = {}): Promise<unknown> {
		const { instance_id, ...forwardParams } = params;
		const ext = resolveExtension(instance_id as string | undefined);
		return sendToExtensionRaw(ext, method, forwardParams);
	},
	getConnectedInstances: snapshotInstances,
	getConnectedCount: () => extensions.size,
	isConnected: () => extensions.size > 0,
	getPort: () => wsPort(),
	getDaemonVersion: () => DAEMON_VERSION,
	refreshAllInstanceInfo,
	requestRestart: (delayMs = 100) => {
		setTimeout(() => shutdown(0), delayMs).unref();
	},
};

// Build registry up front so list_tools is cheap.
const registry = new ToolRegistry(toolContext);

// -----------------------------------------------------------------------------
// MCP client (UDS) handling
// -----------------------------------------------------------------------------

function sendToClient(client: McpClient, msg: DaemonToClient): void {
	try {
		client.sock.write(JSON.stringify(msg) + '\n');
	} catch (err: any) {
		// EPIPE/ECONNRESET = client closed mid-write (normal). Log anything else.
		if (err?.code !== 'EPIPE' && err?.code !== 'ECONNRESET') {
			log(`Failed to write to client ${client.id}:`, err);
		}
	}
}

function handleClientMessage(client: McpClient, raw: string): void {
	let msg: ClientToDaemon;
	try {
		msg = JSON.parse(raw) as ClientToDaemon;
	} catch (err) {
		log(`Bad NDJSON from client ${client.id}:`, err);
		return;
	}

	switch (msg.kind) {
		case 'list_tools':
			sendToClient(client, {
				kind: 'list_tools_result',
				id: msg.id,
				tools: registry.listDescriptors(),
			});
			break;
		case 'call_tool':
			(async () => {
				try {
					const result = await registry.dispatch(msg.name, msg.arguments);
					sendToClient(client, { kind: 'call_tool_result', id: msg.id, result });
				} catch (err: any) {
					sendToClient(client, {
						kind: 'call_tool_result',
						id: msg.id,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			})();
			break;
		default: {
			const _exhaustive: never = msg;
			log(`Unknown message kind from client ${client.id}:`, _exhaustive);
		}
	}
}

function disconnectClient(client: McpClient): void {
	clients.delete(client.id);
	log(`Client ${client.id} disconnected (${clients.size} remaining)`);
	scheduleIdleExitCheck();
}

// -----------------------------------------------------------------------------
// Extension (WS) handling
// -----------------------------------------------------------------------------

// Merge only defined fields so a partial push (e.g. a tab-switch event fired
// before the extension could resolve the project name) cannot blank fields the
// daemon already knows.
function updateInstanceInfo(instanceId: string, data: Record<string, unknown>): void {
	const ext = extensions.get(instanceId);
	if (!ext) return;
	if (typeof data.extensionVersion === 'string' && data.extensionVersion !== ext.info.extensionVersion) {
		ext.info.extensionVersion = data.extensionVersion;
		if (data.extensionVersion !== DAEMON_VERSION) {
			log(`WARNING: extension ${instanceId} runs v${data.extensionVersion} but this daemon is v${DAEMON_VERSION}; reinstall the .eext or run bridge_restart so both layers match`);
		}
	}
	if (typeof data.editorVersion === 'string') ext.info.editorVersion = data.editorVersion;
	if (data.projectName !== undefined) ext.info.projectName = data.projectName as string;
	if (data.currentDocument !== undefined) ext.info.currentDocument = data.currentDocument as string;
	if (data.documentType !== undefined) ext.info.documentType = data.documentType as string;
	if (data.documents !== undefined) ext.info.documents = data.documents as Array<{ title: string; uuid: string }>;
}

function handleExtensionMessage(instanceId: string, ws: WebSocket, raw: string): void {
	let msg: any;
	try {
		msg = JSON.parse(raw);
	} catch (err) {
		log(`Bad JSON from extension ${instanceId}:`, err);
		return;
	}

	if (msg.type === 'ping') {
		const ext = extensions.get(instanceId);
		if (ext && ext.ws.readyState === WebSocket.OPEN) {
			ext.ws.send(JSON.stringify({ type: 'pong' }));
		}
		return;
	}

	if (msg.type === 'instanceInfo') {
		updateInstanceInfo(instanceId, msg.data || {});
		return;
	}

	// Diagnostic line from the extension (it has no filesystem access, so it
	// ships logs here). Sanitise: strip CR/LF and cap length so a log line
	// can't be smuggled with forged prefixes or blow up the file.
	if (msg.type === 'log') {
		const raw = typeof msg.data?.message === 'string' ? msg.data.message : '';
		const safe = raw.replace(/[\r\n]+/g, ' ').slice(0, 2000);
		log(`[ext ${instanceId}] ${safe}`);
		return;
	}

	// Response to a prior RPC. id is the daemon-internal id.
	const id: string = msg.id;
	const p = pendingExtRequests.get(id);
	if (!p) return;
	// Only the socket the request went out on may answer it. RPC ids are
	// global and sequential, so without this check any connected extension
	// (or a reconnected socket for the same instance) could resolve another
	// instance's pending request.
	if (p.ws !== ws) {
		log(`Ignoring response for ${id} from wrong socket (instance: ${instanceId})`);
		return;
	}
	clearTimeout(p.timer);
	pendingExtRequests.delete(id);
	if (msg.error !== undefined) p.reject(new Error(String(msg.error)));
	else p.resolve(msg.result);
}

async function requestInstanceInfo(instanceId: string): Promise<void> {
	const ext = extensions.get(instanceId);
	if (!ext || ext.ws.readyState !== WebSocket.OPEN) return;
	try {
		const result = await sendToExtensionRaw(ext, 'instance.getInfo', {});
		updateInstanceInfo(instanceId, (result as Record<string, unknown>) || {});
	} catch {
		// Non-critical; info will be updated when the extension pushes instanceInfo.
	}
}

async function refreshAllInstanceInfo(): Promise<void> {
	await Promise.allSettled(Array.from(extensions.keys()).map((id) => requestInstanceInfo(id)));
}

// -----------------------------------------------------------------------------
// Idle exit
// -----------------------------------------------------------------------------

function scheduleIdleExitCheck(): void {
	if (clients.size > 0) {
		if (idleExitTimer !== null) {
			clearTimeout(idleExitTimer);
			idleExitTimer = null;
		}
		return;
	}
	if (idleExitTimer !== null) return;
	const sec = idleExitSeconds();
	idleExitTimer = setTimeout(() => {
		idleExitTimer = null;
		if (clients.size === 0) {
			log(`Idle for ${sec}s with no MCP clients — shutting down.`);
			shutdown(0);
		}
	}, sec * 1000);
}

function cancelIdleExit(): void {
	if (idleExitTimer !== null) {
		clearTimeout(idleExitTimer);
		idleExitTimer = null;
	}
}

// -----------------------------------------------------------------------------
// Servers
// -----------------------------------------------------------------------------

let wss: WebSocketServer | null = null;
let uds: ReturnType<typeof createNetServer> | null = null;

function startWebSocketServer(): Promise<void> {
	return new Promise((resolve, reject) => {
		const port = wsPort();
		const server = new WebSocketServer({
			port,
			host: '127.0.0.1',
			verifyClient: (info: { origin: string; req: IncomingMessage; secure: boolean }) => {
				const remote = info.req.socket.remoteAddress ?? '?';
				const ua = info.req.headers['user-agent'] ?? '?';
				const allowed = isAllowedOrigin(info.origin);
				log(`WS handshake: origin=${info.origin || '(none)'} remote=${remote} ua=${ua} -> ${allowed ? 'accepted' : 'rejected'}`);
				return allowed;
			},
		});

		server.on('listening', () => {
			log(`WS listening on 127.0.0.1:${port}`);
			resolve();
		});

		server.on('error', (err) => {
			log('WS error:', err);
			reject(err);
		});

		server.on('connection', (ws, req) => {
			const url = new URL(req.url || '/', `http://localhost:${port}`);
			const instanceId = url.searchParams.get('instanceId');
			if (!instanceId) {
				log('Extension connected without instanceId, rejecting');
				ws.close(4001, 'instanceId query parameter required');
				return;
			}
			// Validate shape — extension always sends lowercase hex. Reject
			// anything else so newlines/control chars can't be smuggled into
			// log lines, Map keys, or error messages.
			if (!/^[a-f0-9]{1,32}$/.test(instanceId)) {
				log('Extension connected with malformed instanceId, rejecting');
				ws.close(4002, 'instanceId must be 1-32 lowercase hex chars');
				return;
			}

			// A token supplied in the URL is verified up front; a wrong one is
			// rejected outright, a correct one pre-authenticates the connection.
			const urlToken = url.searchParams.get('token');
			if (urlToken !== null && !tokenMatches(urlToken)) {
				log(`Extension presented an invalid token (instance: ${instanceId}), rejecting`);
				ws.close(4003, 'invalid token');
				return;
			}
			let authed = urlToken !== null;
			let registered = false;
			// Per-connection nonce for the hmac-v1 mutual challenge (D1). Fresh
			// per socket so a captured MAC cannot be replayed on a later
			// connection.
			const serverNonce = randomBytes(16).toString('hex');

			const registerExtension = (): void => {
				const existing = extensions.get(instanceId);
				if (existing) {
					try { existing.ws.close(); } catch { /* noop */ }
					extensions.delete(instanceId);
				}
				const ext: Extension = { ws, info: { instanceId, connectedAt: Date.now() } };
				extensions.set(instanceId, ext);
				registered = true;
				log(`Extension connected (instance: ${instanceId})`);
				ws.send(JSON.stringify({ type: 'hello', agentId: 'daemon' }));
				requestInstanceInfo(instanceId).catch(() => { /* non-critical */ });
			};

			// D2: the extension sends exactly one auth answer per challenge, so
			// once we have seen it there is nothing left to probe for — without
			// this flag, a connection that never authenticates (browser build,
			// permission off: the DEFAULT posture) would tryParseAuthAnswer —
			// a full JSON.parse — on EVERY message forever, double-parsing
			// multi-MB document-source responses on the daemon thread.
			let authAnswered = false;

			ws.on('message', (data) => {
				const raw = data.toString();
				if (!authed && !authAnswered) {
					const answer = tryParseAuthAnswer(raw);
					if (answer !== undefined) {
						authAnswered = true;
						if (answer.kind === 'hmac') {
							// D1 mutual auth: verify the extension's MAC over our
							// nonce, then prove OUR token knowledge back so the
							// extension can tell a real daemon from a rogue
							// listener on this port.
							const expected = wsAuthToken !== null
								? hmacHex(wsAuthToken, extMacMessage(serverNonce, answer.clientNonce))
								: null;
							if (expected !== null && macMatches(expected, answer.mac)) {
								authed = true;
								log(`Extension verified via hmac-v1 (instance: ${instanceId})`);
								// auth.ok goes out BEFORE registration: registering
								// sends hello and an instance.getInfo request, and
								// since 1.6.1 the extension holds requests until it
								// has checked auth.ok, so the proof must precede them.
								ws.send(JSON.stringify({
									type: 'auth.ok',
									mac: hmacHex(wsAuthToken!, daemonMacMessage(answer.clientNonce, serverNonce)),
								}));
								if (!registered) registerExtension();
							} else {
								log(`Extension hmac answer INVALID (instance: ${instanceId}), closing`);
								ws.close(4003, 'invalid auth mac');
							}
							return;
						}
						const token = answer.token;
						if (token !== null && tokenMatches(token)) {
							authed = true;
							log(`Extension token verified (legacy raw-token answer; instance: ${instanceId})`);
							if (!registered) registerExtension();
						} else if (token !== null) {
							log(`Extension answered the token challenge INCORRECTLY (instance: ${instanceId}), closing`);
							ws.close(4003, 'invalid token');
						} else if (WS_AUTH_REQUIRED) {
							log(`Extension could not read the ws-token file (instance: ${instanceId}), closing (EDA_WS_AUTH=require)`);
							ws.close(4004, 'token required (EDA_WS_AUTH=require)');
						} else {
							log(`Extension could not read the ws-token file (instance: ${instanceId}), continuing on Origin trust`);
						}
						return;
					}
				}
				// Non-auth traffic from a quarantined socket is dropped —
				// including after a null/failed answer in require mode, where the
				// close is still in flight.
				if (!authed && !registered) return;
				handleExtensionMessage(instanceId, ws, raw);
			});

			ws.on('close', () => {
				log(`Extension disconnected (instance: ${instanceId})`);
				// A reconnect with the same instanceId replaces the map entry
				// before this old socket's close event fires. Only remove the
				// entry if it still belongs to this socket, and only reject
				// pendings that went out on this socket.
				if (extensions.get(instanceId)?.ws === ws) {
					extensions.delete(instanceId);
				}
				for (const [id, p] of pendingExtRequests) {
					if (p.ws === ws) {
						clearTimeout(p.timer);
						pendingExtRequests.delete(id);
						p.reject(new Error(`EDA Pro Extension disconnected (instance: ${instanceId})`));
					}
				}
			});

			ws.on('error', (err) => {
				log(`Extension WS error (instance: ${instanceId}):`, err);
			});

			// Challenge every connection; the answer only decides anything under
			// EDA_WS_AUTH=require, but a correct answer is always logged and a
			// wrong one always closes (see the C4 note above). scheme+serverNonce
			// upgrade the exchange to hmac-v1 mutual auth (D1); an old .eext
			// ignores them and answers with the raw token (legacy path above).
			// EasyEDA 4.1 can only read the token inside its own app data folder,
			// so point the extension at the mirror there when one could be written
			// (3.2 reads either); otherwise at the state-dir copy, as before.
			const mirror = writeTokenMirror(edaAppNameFromUserAgent(req.headers['user-agent']));
			ws.send(JSON.stringify({ type: 'auth.challenge', tokenPath: mirror ?? wsTokenPath(), scheme: AUTH_SCHEME_HMAC_V1, serverNonce }));

			if (WS_AUTH_REQUIRED && !authed) {
				// Quarantine: not registered, no request routing, until the token
				// challenge is answered correctly.
				const authTimer = setTimeout(() => {
					if (!authed && ws.readyState === WebSocket.OPEN) {
						log(`Extension did not answer the token challenge in ${WS_AUTH_TIMEOUT_MS}ms (instance: ${instanceId}), closing`);
						ws.close(4005, 'auth timeout');
					}
				}, WS_AUTH_TIMEOUT_MS);
				ws.once('close', () => clearTimeout(authTimer));
			} else {
				registerExtension();
			}
		});

		wss = server;
	});
}

function startUdsServer(sockPath: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const server = createNetServer((sock) => {
			const client: McpClient = {
				id: randomBytes(4).toString('hex'),
				sock,
				buffer: '',
			};
			clients.set(client.id, client);
			cancelIdleExit();
			log(`Client ${client.id} connected (${clients.size} total)`);

			sock.setEncoding('utf8');
			sock.on('data', (chunk: string) => {
				client.buffer += chunk;
				let nl: number;
				while ((nl = client.buffer.indexOf('\n')) !== -1) {
					const line = client.buffer.slice(0, nl);
					client.buffer = client.buffer.slice(nl + 1);
					if (line.length > 0) handleClientMessage(client, line);
				}
			});

			sock.on('close', () => disconnectClient(client));
			sock.on('error', (err: any) => {
				if (err?.code !== 'EPIPE' && err?.code !== 'ECONNRESET') {
					log(`Client ${client.id} socket error:`, err);
				}
			});
		});

		server.on('error', (err) => reject(err));
		server.listen(sockPath, () => {
			log(`UDS listening at ${sockPath}`);
			// A Windows named pipe has no file: nothing to chmod, and nothing
			// that can be unlinked out from under us, so no monitor either.
			// (Its stat would open a client connection to the pipe, and a busy
			// pipe would read as "disappeared" and kill a healthy daemon.)
			if (!usesNamedPipe()) {
				// Restrict the socket to the owning user. The state dir is already
				// 0700, but lock the socket file too as defence in depth (some
				// platforms gate UDS connect on the socket's own mode). Best-effort:
				// a chmod failure shouldn't stop the daemon from serving.
				chmod(sockPath, 0o600).catch((err) => log('chmod socket failed:', err));
				startUdsFileMonitor(sockPath);
			}
			resolve();
		});

		uds = server;
	});
}

// Safety net: if our UDS file gets unlinked (or replaced) out from under us,
// new clients can no longer reach us via the well-known path. The process is
// still alive holding the WS port, so a fresh daemon spawn would EADDRINUSE
// and crash, leaving the system wedged. Detect the situation and exit so a
// new daemon can bind cleanly.
//
// 5s polling cadence + 1s grace before exit caps thrash if something is
// actively deleting the file in a loop.
//
// Key is dev:ino, not ino alone — ino is only unique within a filesystem, so if
// the state dir ever lives on a different mount than something with a colliding
// inode number, bare ino comparison could spuriously match.
let udsInodeKey: string | null = null;
let udsMonitorInterval: ReturnType<typeof setInterval> | null = null;
let udsMonitorExitTimer: ReturnType<typeof setTimeout> | null = null;

function startUdsFileMonitor(sockPath: string): void {
	try {
		const st = statSync(sockPath);
		udsInodeKey = `${st.dev}:${st.ino}`;
	} catch (err) {
		log('UDS monitor: initial stat failed, skipping monitor:', err);
		return;
	}

	udsMonitorInterval = setInterval(() => {
		if (shuttingDown || udsMonitorExitTimer) return;
		let currentKey: string | null = null;
		try {
			const st = statSync(sockPath);
			currentKey = `${st.dev}:${st.ino}`;
		} catch {
			currentKey = null;
		}
		if (currentKey === udsInodeKey) return;

		log(
			`UDS file at ${sockPath} disappeared or replaced ` +
			`(expected inode ${udsInodeKey}, found ${currentKey ?? 'missing'}). ` +
			`Self-terminating in 1s so a fresh daemon can take over.`,
		);
		udsMonitorExitTimer = setTimeout(() => shutdown(2), 1000);
		udsMonitorExitTimer.unref();
	}, 5000);
	udsMonitorInterval.unref();
}

function stopUdsFileMonitor(): void {
	if (udsMonitorInterval) {
		clearInterval(udsMonitorInterval);
		udsMonitorInterval = null;
	}
	if (udsMonitorExitTimer) {
		clearTimeout(udsMonitorExitTimer);
		udsMonitorExitTimer = null;
	}
}

async function bindUdsWithSingletonCheck(): Promise<void> {
	const sockPath = socketPath();

	try {
		await startUdsServer(sockPath);
		return;
	} catch (err: any) {
		if (err?.code !== 'EADDRINUSE') throw err;
	}

	const alive = await probeAlive(sockPath);
	if (alive) {
		log(`Another daemon already running at ${sockPath} — exiting.`);
		process.exit(0);
	}

	// A named pipe dies with its owner, so on Windows there is no stale file
	// to clear; the retry alone covers an owner that exited mid-probe.
	log(`Stale socket at ${sockPath} — unlinking and retrying.`);
	if (!usesNamedPipe()) {
		try { await unlink(sockPath); } catch { /* noop */ }
	}
	await startUdsServer(sockPath);
}

function probeAlive(path: string, timeoutMs = 300): Promise<boolean> {
	return new Promise((resolve) => {
		const sock = createConnection(path);
		let settled = false;
		const done = (ok: boolean) => {
			if (settled) return;
			settled = true;
			try { sock.destroy(); } catch { /* noop */ }
			resolve(ok);
		};
		const timer = setTimeout(() => done(false), timeoutMs);
		sock.once('connect', () => { clearTimeout(timer); done(true); });
		sock.once('error', () => { clearTimeout(timer); done(false); });
	});
}

// -----------------------------------------------------------------------------
// Shutdown
// -----------------------------------------------------------------------------

let shuttingDown = false;
function shutdown(code: number): void {
	if (shuttingDown) return;
	shuttingDown = true;

	stopUdsFileMonitor();

	for (const ext of extensions.values()) {
		try {
			if (ext.ws.readyState === WebSocket.OPEN) {
				ext.ws.send(JSON.stringify({ type: 'shutdown', agentId: 'daemon' }));
			}
			ext.ws.close();
		} catch { /* noop */ }
	}
	extensions.clear();

	for (const client of clients.values()) {
		try { client.sock.destroy(); } catch { /* noop */ }
	}
	clients.clear();

	const done = () => {
		// Await the unlinks — exiting on the next line would abandon them,
		// leaving a stale socket/pid file that costs every restart an
		// EADDRINUSE → probe → unlink → rebind cycle.
		const files = usesNamedPipe() ? [pidPath(), wsTokenPath()] : [socketPath(), pidPath(), wsTokenPath()];
		files.push(...wsTokenMirrors);
		void Promise.allSettled(files.map((f) => unlink(f)))
			.then(() => process.exit(code));
	};

	let waiting = 0;
	if (wss) {
		waiting++;
		wss.close(() => { if (--waiting === 0) done(); });
	}
	if (uds) {
		waiting++;
		uds.close(() => { if (--waiting === 0) done(); });
	}
	if (waiting === 0) done();

	setTimeout(() => process.exit(code), 2000).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

// -----------------------------------------------------------------------------
// Main
// -----------------------------------------------------------------------------

async function main(): Promise<void> {
	await mkdir(stateDir(), { recursive: true });
	// Lock the state dir to the owning user (0700). It holds the UDS socket and
	// pid file; a world-traversable dir would let other local users reach the
	// socket, which carries file-writing tool calls. Explicit chmod because
	// mkdir's mode is subject to umask. Best-effort — don't abort startup.
	await chmod(stateDir(), 0o700).catch((err) => log('chmod state dir failed:', err));
	await bindUdsWithSingletonCheck();
	// Per-run WS auth token (C4): written after the singleton check so a
	// second daemon start cannot clobber the running daemon's token.
	wsAuthToken = randomBytes(32).toString('hex');
	await writeFile(wsTokenPath(), wsAuthToken, { mode: 0o600 });
	await startWebSocketServer();
	await writeFile(pidPath(), String(process.pid));
	// Q5: this switch disables the last Origin-based control on the WS
	// listener; under the default auth policy that leaves it fully
	// unauthenticated. Make it impossible to have set and forgotten.
	if (process.env.EDA_WS_ALLOW_ALL_ORIGINS === '1') {
		log('WARNING: EDA_WS_ALLOW_ALL_ORIGINS=1 — the WS Origin allowlist is DISABLED and any local page or process may connect (subject to the auth policy). This is a debugging escape hatch; unset it for normal use.');
	}
	log(`Daemon v${DAEMON_VERSION} started (pid ${process.pid}, idle-exit ${idleExitSeconds()}s, tools=${registry.listDescriptors().length})`);
	scheduleIdleExitCheck();
}

main().catch((err) => {
	log('Fatal:', err);
	process.exit(1);
});
