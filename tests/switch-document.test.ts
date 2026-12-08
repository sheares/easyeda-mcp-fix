import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveOpenedId, switchToDocument, type SwitchDocumentDeps } from '../src/extension/switch-document';

const ITEM = 'item-0001';
const PROJ = 'proj-0001';

function makeDeps(tree: unknown = { children: [] }) {
	const calls: string[] = [];
	const deps: SwitchDocumentDeps = {
		openDocument: async (id) => { calls.push(`open:${id}`); return `${id}@${PROJ}`; },
		getSplitScreenTree: async () => tree,
		openSymbolInEditor: async (id, lib) => { calls.push(`sym:${id}:${lib}`); return 'sym-tab'; },
		openFootprintInEditor: async (id, lib) => { calls.push(`fp:${id}:${lib}`); return 'fp-tab'; },
	};
	return { deps, calls };
}

test('a bare id opens directly and returns the tab id', async () => {
	const { deps, calls } = makeDeps();
	assert.equal(await switchToDocument(ITEM, deps), `${ITEM}@${PROJ}`);
	assert.deepEqual(calls, [`open:${ITEM}`]);
});

test('an id with a project suffix is stripped before openDocument', async () => {
	const { deps, calls } = makeDeps({ tabs: [{ tabId: `${ITEM}@${PROJ}`, data: { doctype: 3 } }] });
	await switchToDocument(`${ITEM}@${PROJ}`, deps);
	assert.deepEqual(calls, [`open:${ITEM}`]);
});

test('symbol and footprint tabs go through openInEditor', async () => {
	const tree = { children: [{ tabs: [
		{ tabId: `${ITEM}@lib1`, data: { doctype: 2 } },
		{ tabId: `fp-item@lib2`, data: { doctype: 4 } },
	] }] };
	const a = makeDeps(tree);
	assert.equal(await switchToDocument(`${ITEM}@lib1`, a.deps), 'sym-tab');
	assert.deepEqual(a.calls, [`sym:${ITEM}:lib1`]);
	const b = makeDeps(tree);
	assert.equal(await switchToDocument('fp-item@lib2', b.deps), 'fp-tab');
	assert.deepEqual(b.calls, ['fp:fp-item:lib2']);
});

test('resolveOpenedId prefers the returned tab id', () => {
	assert.equal(resolveOpenedId(`${ITEM}@${PROJ}`, ITEM), `${ITEM}@${PROJ}`);
	assert.equal(resolveOpenedId(null, ITEM), ITEM);
	assert.equal(resolveOpenedId(undefined, `${ITEM}@${PROJ}`), `${ITEM}@${PROJ}`);
});
