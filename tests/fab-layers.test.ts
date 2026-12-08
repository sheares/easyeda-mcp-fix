import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fabLayerFileName, normalizeFabLayers, selectFabLayers } from '../src/extension/handlers/fab-layers';

// 4-layer board: Top, Inner1 (plane), Inner2 (signal), Bottom, plus aux layers.
const layers = [
	{ id: 1, type: 'SIGNAL', layerStatus: 1 },
	{ id: 15, type: 'PLANE', layerStatus: 1 },
	{ id: 16, type: 'SIGNAL', layerStatus: 2 },
	{ id: 2, type: 'SIGNAL', layerStatus: 1 },
	{ id: 3, type: 'SILKSCREEN', layerStatus: 1 },
	{ id: 4, type: 'SILKSCREEN', layerStatus: 2 }, // used but hidden
	{ id: 5, type: 'SOLDER_MASK', layerStatus: 1 },
	{ id: 6, type: 'SOLDER_MASK', layerStatus: 1 },
	{ id: 7, type: 'PASTE_MASK', layerStatus: 1 },
	{ id: 8, type: 'PASTE_MASK', layerStatus: 0 },
	{ id: 17, type: 'SIGNAL', layerStatus: 0 }, // unused inner
	{ id: 9, type: 'ASSEMBLY', layerStatus: 1 },
	{ id: 12, type: 'OTHER', layerStatus: 1 }, // document layer
	{ id: 11, type: 'OTHER', layerStatus: 1 }, // board outline
	{ id: 99, type: 'CUSTOM', layerStatus: 1 },
];

test('selectFabLayers keeps used fab layers, hidden ones and the outline', () => {
	const ids = selectFabLayers(layers, 'isMirror').map((l) => l.layerId);
	assert.deepEqual(ids, [1, 15, 16, 2, 3, 4, 5, 6, 7, 11, 56]);
});

test('selectFabLayers drops unused, assembly, document and custom layers', () => {
	const ids = selectFabLayers(layers, 'isMirror').map((l) => l.layerId);
	for (const bad of [8, 17, 9, 12, 99]) assert.ok(!ids.includes(bad), `layer ${bad}`);
});

test('selectFabLayers uses the requested mirror key', () => {
	assert.deepEqual(selectFabLayers(layers.slice(0, 1), 'isMirror', false), [{ layerId: 1, isMirror: false }]);
	assert.deepEqual(selectFabLayers(layers.slice(0, 1), 'mirror', false), [{ layerId: 1, mirror: false }]);
	assert.deepEqual(selectFabLayers(layers.slice(0, 1), 'mirror')[0], { fileName: 'Gerber_TopLayer', layerName: 'Top', layerId: 1, mirror: false });
});

test('selectFabLayers adds fileName and layerName from the table, inner and custom naming', () => {
	const out = selectFabLayers(layers, 'isMirror');
	const by = (id: number) => out.find((l) => l.layerId === id);
	assert.deepEqual(by(1), { fileName: 'Gerber_TopLayer', layerName: 'Top', layerId: 1, isMirror: false });
	assert.equal(by(3)?.fileName, 'Gerber_TopSilkscreenLayer');
	assert.equal(by(5)?.fileName, 'Gerber_TopSolderMaskLayer');
	assert.equal(by(11)?.fileName, 'Gerber_BoardOutlineLayer');
	assert.equal(by(15)?.fileName, 'Gerber_InnerLayer1');
	assert.equal(by(16)?.layerName, 'Inner:2');
	assert.equal(fabLayerFileName(46), 'Gerber_InnerLayer32');
	assert.equal(fabLayerFileName(71), 'Gerber_CustomLayer1');
	assert.equal(fabLayerFileName(270), 'Gerber_CustomLayer200');
	assert.deepEqual(by(56), { fileName: 'Gerber_DrillDrawingLayer', layerName: 'DrillDrawing', layerId: 56, isMirror: false });
});

test('an id outside the table gets a generic name', () => {
	const [e] = normalizeFabLayers([{ layerId: 400, isMirror: false }, { layerId: 56 }], 'isMirror');
	assert.equal(e.fileName, 'Gerber_Layer400');
	assert.equal(e.layerName, 'Layer400');
});

test('normalizeFabLayers appends 56 once, keeps caller fields, leaves [] alone', () => {
	const out = normalizeFabLayers([{ layerId: 1, isMirror: true, fileName: 'mine' }, { layerId: 56 }], 'isMirror');
	assert.equal(out.length, 2, '56 already present, not added again');
	assert.equal(out[0].fileName, 'mine');
	assert.equal(out[0].isMirror, true);
	assert.equal(out[0].layerName, 'Top');
	assert.equal(out[1].fileName, 'Gerber_DrillDrawingLayer');
	const added = normalizeFabLayers([{ layerId: 2 }], 'isMirror');
	assert.deepEqual(added.map((l) => l.layerId), [2, 56]);
	assert.deepEqual(normalizeFabLayers([], 'isMirror'), []);
});
