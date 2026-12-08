// editor_open_document checks where the editor landed, so an open that did
// nothing (4.1's openDocument returns null for an unknown uuid, and the
// extension then answers with the id it was asked for) is an error, not a
// success. Synthetic ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editorTools, openVerifyTiming } from '../src/bridge-daemon/tools/editor-tools';

// Short re-checks in tests (the tool waits up to about 1.4 s for a slow tab).
openVerifyTiming.polls = 4;
openVerifyTiming.delayMs = 1;
import type { ToolContext } from '../src/bridge-daemon/types';

const PROJECT = 'p0000000000000000000000000000000000000000000000000000000000000001';
const PCB = `aaaa000000000001@${PROJECT}`;
const SHEET = `bbbb000000000002@${PROJECT}`;
const FOOTPRINT = `cccc000000000003@${PROJECT}`;

function toolWith(opts: { opened: unknown; active?: unknown; activeThrows?: boolean; activeAfter?: { reads: number; doc: unknown } }) {
	let reads = 0;
	const sent: string[] = [];
	const ctx: ToolContext = {
		sendToExtension: async (method) => {
			sent.push(method);
			if (method === 'editor.openDocument') return opts.opened;
			if (method === 'editor.getCurrentDocument') {
				reads++;
				if (opts.activeThrows) throw new Error('no document');
				if (opts.activeAfter && reads > opts.activeAfter.reads) return { document: opts.activeAfter.doc };
				return { document: opts.active };
			}
			throw new Error(`unexpected ${method}`);
		},
		getConnectedInstances: () => [{ instanceId: 'inst-1', connectedAt: 0, editorVersion: '4.1.126' }],
		getConnectedCount: () => 1,
		isConnected: () => true,
		getPort: () => 16168,
		getDaemonVersion: () => '0.0.0-test',
		refreshAllInstanceInfo: async () => {},
		requestRestart: () => {},
	};
	const tool = editorTools(ctx).find((t) => t.name === 'editor_open_document');
	assert.ok(tool, 'editor_open_document is defined');
	const run = async (documentUuid: string) => {
		const out = (await tool.handler({ documentUuid } as any)) as { content: Array<{ text: string }> };
		return JSON.parse(out.content[0].text);
	};
	return { run, sent, reads: () => reads };
}

const doc = (tabId: string, documentType = 3) => ({ documentType, uuid: tabId.split('@')[0], tabId });

test('an unknown uuid is an error naming the active document', async () => {
	// What 4.1 did live: nothing opened, the extension answered with the asked-for id.
	const { run, sent } = toolWith({ opened: '0123456789abcdef', active: doc(PCB) });
	await assert.rejects(run('0123456789abcdef'), (e: Error) => {
		assert.match(e.message, /^Did not open "0123456789abcdef"/);
		assert.ok(e.message.includes(PCB), 'names where the editor still is');
		assert.ok(e.message.includes('The editor is on that document now'), 'says where the editor is');
		return true;
	});
	assert.deepEqual(sent, ['editor.openDocument', ...Array(4).fill('editor.getCurrentDocument')], 'checked again before giving up');
});

test('the same item uuid in another project is an error', async () => {
	// Copied projects share page uuids, and the open strips the project part,
	// so the editor can land on the open project's page of the same uuid.
	const other = `bbbb000000000002@p0000000000000000000000000000000000000000000000000000000000000009`;
	const { run } = toolWith({ opened: other, active: doc(SHEET, 1) });
	await assert.rejects(run(other), /same item, another project/);
	const miss = toolWith({ opened: `dddd000000000004@${PROJECT}`, active: doc(SHEET, 1) });
	await assert.rejects(miss.run(`dddd000000000004@${PROJECT}`), /Did not open/);
});

test('an open that landed returns the tab id, by full or bare id', async () => {
	assert.equal(await toolWith({ opened: SHEET, active: doc(SHEET, 1) }).run(SHEET), SHEET);
	assert.equal(await toolWith({ opened: SHEET, active: doc(SHEET, 1) }).run(SHEET.split('@')[0]), SHEET);
});

test('a library tab that becomes active a moment later passes', async () => {
	// Seen live on 4.1: the footprint tab was active by the next call, but not on the first read.
	const t = toolWith({ opened: FOOTPRINT, active: doc(PCB), activeAfter: { reads: 2, doc: doc(FOOTPRINT, 4) } });
	assert.equal(await t.run(FOOTPRINT), FOOTPRINT);
	assert.equal(t.reads(), 3);
});

test('an open that lands at once is read once', async () => {
	const t = toolWith({ opened: PCB, active: doc(PCB) });
	await t.run(PCB);
	assert.equal(t.reads(), 1);
});

test('a library tab that opened (open call returns nothing) passes', async () => {
	// Seen live on 4.1: a footprint tab reports uuid = footprint, tabId = footprint@project.
	const { run } = toolWith({ opened: FOOTPRINT, active: doc(FOOTPRINT, 4) });
	assert.equal(await run(FOOTPRINT), FOOTPRINT);
});

test('when the active document cannot be read, the open is not failed', async () => {
	assert.equal(await toolWith({ opened: SHEET, activeThrows: true }).run(SHEET), SHEET);
	assert.equal(await toolWith({ opened: SHEET, active: undefined }).run(SHEET), SHEET);
});
