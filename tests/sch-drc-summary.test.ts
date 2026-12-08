import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseDrcResult } from '../src/extension/handlers/drc-result';

function records(n: number): Array<Record<string, unknown>> {
	return Array.from({ length: n }, (_, i) => ({
		type: i % 4 === 0 ? 'error' : 'warn',
		rule: i % 3 === 0 ? 'RULE_A' : 'RULE_B',
		primitives: [{ primitiveId: `p${i}`, sheet: 'sheet-1', name: `N${i}` }],
	}));
}

test('per-violation records get byRule and byType counts', () => {
	const out: any = normaliseDrcResult(records(12));
	assert.equal(out.passed, false);
	assert.equal(out.errors.length, 12);
	assert.equal(out.summary.total, 12);
	assert.deepEqual(out.summary.byRule, { RULE_A: 4, RULE_B: 8 });
	assert.deepEqual(out.summary.byType, { error: 3, warn: 9 });
	assert.equal(out.note, undefined, 'no grouped note for per-violation records');
	assert.equal(out.truncated, undefined);
});

test('records over maxErrors are cut and truncated says how many are left out', () => {
	const out: any = normaliseDrcResult(records(178), true, 100);
	assert.equal(out.errors.length, 100);
	assert.equal(out.summary.total, 178, 'summary counts every record');
	assert.equal(out.summary.byRule.RULE_A + out.summary.byRule.RULE_B, 178);
	assert.equal(out.truncated.shown, 100);
	assert.equal(out.truncated.omitted, 78);
	assert.equal(out.truncated.total, 178);
});

test('the default cap is 100 and maxErrors 0 lists nothing', () => {
	assert.equal((normaliseDrcResult(records(150)) as any).errors.length, 100);
	const zero: any = normaliseDrcResult(records(5), true, 0);
	assert.equal(zero.errors.length, 0);
	assert.equal(zero.truncated.omitted, 5);
});

test('grouped categories keep the grouped note and have no byRule', () => {
	const out: any = normaliseDrcResult([{ type: 'warn', count: 4 }, { type: 'error', count: 2 }]);
	assert.equal(out.summary.total, 6);
	assert.deepEqual(out.summary.byType, { warn: 4, error: 2 });
	assert.equal(out.summary.byRule, undefined);
	assert.match(String(out.note), /grouped/);
	assert.equal(out.truncated, undefined);
});

test('an empty array passes', () => {
	assert.deepEqual(normaliseDrcResult([]), { passed: true, errors: [] });
});
