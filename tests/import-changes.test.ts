// pcb_import_changes with force: backed up first, and the note says what
// force did on the connected build (applied at once on 4.1+, ignored on 3.2.209).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analysisTools, importForceNote } from '../src/bridge-daemon/tools/analysis-tools';
import type { ToolContext } from '../src/bridge-daemon/types';

function toolWith(answer: unknown, editorVersion?: string) {
	const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
	const ctx: ToolContext = {
		sendToExtension: async (method, params) => {
			sent.push({ method, params });
			if (method === 'fileManager.getDocumentSource') {
				return { source: '{"type":"DOCHEAD"}', context: { projectUuid: 'proj-1', projectName: 'Test', documentUuid: 'pcb-1', documentType: 3 } };
			}
			return answer;
		},
		getConnectedInstances: () => [{ instanceId: 'inst-1', connectedAt: 0, editorVersion }],
		getConnectedCount: () => 1,
		isConnected: () => true,
		getPort: () => 16168,
		getDaemonVersion: () => '0.0.0-test',
		refreshAllInstanceInfo: async () => {},
		requestRestart: () => {},
	};
	const tool = analysisTools(ctx).find((t) => t.name === 'pcb_import_changes');
	assert.ok(tool, 'pcb_import_changes is defined');
	const run = async (params: Record<string, unknown>) => {
		const out = await tool.handler(params as any) as { content: Array<{ text: string }> };
		return JSON.parse(out.content[0].text);
	};
	return { run, sent };
}

async function withBackupDir<T>(fn: () => Promise<T>): Promise<T> {
	const repo = await mkdtemp(join(tmpdir(), 'eda-import-force-'));
	const prev = process.env.EDA_BACKUP_DIR;
	process.env.EDA_BACKUP_DIR = repo;
	try {
		return await fn();
	} finally {
		if (prev === undefined) delete process.env.EDA_BACKUP_DIR;
		else process.env.EDA_BACKUP_DIR = prev;
		await rm(repo, { recursive: true, force: true });
	}
}

test('pcb_import_changes without force returns EasyEDA\'s answer unchanged and takes no backup', async () => {
	const { run, sent } = toolWith(true);
	assert.equal(await run({ document: 'pcb-1' }), true);
	assert.deepEqual(sent.map((s) => s.method), ['pcb.document.importChanges']);
});

test('pcb_import_changes with force backs up first and returns the SHA', async () => {
	await withBackupDir(async () => {
		const { run, sent } = toolWith(true, '4.1.126');
		const body = await run({ document: 'pcb-1', force: true });
		assert.deepEqual(sent.map((s) => s.method), ['fileManager.getDocumentSource', 'pcb.document.importChanges']);
		assert.equal(sent[1].params?.force, true);
		assert.equal(body.result, true);
		assert.match(body.backup.sha, /^[0-9a-f]{40}$/);
		assert.match(body.note, /applies every change at once/);
		assert.match(body.note, /Backed up prior state/);
	});
});

test('importForceNote picks the note by editor version', () => {
	assert.match(importForceNote('4.1.126'), /applies every change at once/);
	assert.doesNotMatch(importForceNote('4.1.126'), /click Apply/);
	assert.match(importForceNote('3.2.209'), /ignores it/);
	assert.match(importForceNote('3.2.209'), /click Apply/);
	for (const v of [undefined, 'unknown', '']) {
		const note = importForceNote(v);
		assert.match(note, /4\.1\+/);
		assert.match(note, /3\.2\.209/);
	}
});

test('pcb_import_changes picks the note from the connected instance', async () => {
	await withBackupDir(async () => {
		const old = await toolWith(true, '3.2.209').run({ document: 'pcb-1', force: true });
		assert.match(old.note, /click Apply/);
		const unknown = await toolWith(true).run({ document: 'pcb-1', force: true });
		assert.match(unknown.note, /On 4\.1\+/);
	});
});
