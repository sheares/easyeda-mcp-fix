import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactJobStatus, countJobResult, normaliseJobLog } from '../src/extension/handlers/auto-job-shape';

test('an array log passes through', () => {
	const entries = [{ at: 1, level: 'info', message: 'x' }];
	assert.equal(normaliseJobLog(entries), entries);
});

test('a snapshot keeps logs and progress and counts traces and vias without returning them', () => {
	const out = normaliseJobLog({
		logs: [{ message: 'a' }],
		progress: 40,
		result: { traces: [{}, {}, {}], vias: [{}] },
	}) as any;
	assert.deepEqual(out, { logs: [{ message: 'a' }], progress: 40, counts: { traces: 3, vias: 1 } });
});

test('a snapshot without a result array reports no counts rather than zeros', () => {
	const out = normaliseJobLog({ logs: [], result: {} }) as any;
	assert.deepEqual(out, { logs: [] });
	assert.equal(countJobResult(undefined), undefined);
	assert.deepEqual(countJobResult({ vias: [] }), { vias: 0 });
});

test('nothing usable gives an empty log', () => {
	assert.deepEqual(normaliseJobLog(undefined), []);
	assert.deepEqual(normaliseJobLog(null), []);
	assert.deepEqual(normaliseJobLog('x'), []);
});

test('compactJobStatus swaps the geometry arrays for counts and keeps the rest', () => {
	const out = compactJobStatus({ jobId: 'j', state: 'completed', result: { totalNetsCount: 5, traces: [1, 2], vias: [1] } }) as any;
	assert.deepEqual(out.result, { totalNetsCount: 5, traceCount: 2, viaCount: 1 });
	assert.equal(out.state, 'completed');
});

test('compactJobStatus leaves a status without a result alone', () => {
	const s = { jobId: 'j', state: 'running', progress: 10 };
	assert.equal(compactJobStatus(s), s);
	assert.equal(compactJobStatus(null), null);
});
