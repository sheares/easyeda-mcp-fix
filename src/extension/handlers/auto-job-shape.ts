// Shapes the host returns for auto-job reads. Pure module (no `eda` imports).
//
// getAutoJobLog: EasyEDA Pro 3.2.x runtimes returned an array of log entries.
// EasyEDA Pro 4.1 returns a snapshot { logs, result, progress } whose result
// holds the routed `traces` and `vias` arrays (large). Both are accepted; the
// arrays are never passed on whole, only counted.

export interface JobLogSnapshot {
	logs: unknown[];
	progress?: number;
	/** Present only when the host's result carried the array. */
	counts?: { traces?: number; vias?: number };
}

function countOf(result: unknown, key: string): number | undefined {
	const v = result && typeof result === 'object' ? (result as Record<string, unknown>)[key] : undefined;
	return Array.isArray(v) ? v.length : undefined;
}

/** Trace and via counts from a job result; a count is left out when the array is absent, never reported as 0. */
export function countJobResult(result: unknown): { traces?: number; vias?: number } | undefined {
	const traces = countOf(result, 'traces');
	const vias = countOf(result, 'vias');
	if (traces === undefined && vias === undefined) return undefined;
	const out: { traces?: number; vias?: number } = {};
	if (traces !== undefined) out.traces = traces;
	if (vias !== undefined) out.vias = vias;
	return out;
}

/** An array stays an array (old shape); a snapshot becomes { logs, progress, counts }. */
export function normaliseJobLog(log: unknown): unknown[] | JobLogSnapshot {
	if (Array.isArray(log)) return log;
	if (log && typeof log === 'object') {
		const snap = log as { logs?: unknown; progress?: unknown; result?: unknown };
		const out: JobLogSnapshot = { logs: Array.isArray(snap.logs) ? snap.logs : [] };
		if (typeof snap.progress === 'number' && Number.isFinite(snap.progress)) out.progress = snap.progress;
		const counts = countJobResult(snap.result);
		if (counts) out.counts = counts;
		return out;
	}
	return [];
}

/**
 * A status object with a bulky `result` replaced by what it counts: the traces
 * and vias arrays become trace/via counts, everything else in the result (net
 * counts, failedNets, duration) stays as the host sent it.
 */
export function compactJobStatus<T>(status: T): T {
	if (!status || typeof status !== 'object') return status;
	const s = status as Record<string, unknown>;
	const r = s.result;
	if (!r || typeof r !== 'object' || Array.isArray(r)) return status;
	const { traces, vias, ...rest } = r as Record<string, unknown>;
	const counts = countJobResult(r);
	const result: Record<string, unknown> = { ...rest };
	if (counts?.traces !== undefined) result.traceCount = counts.traces;
	else if (traces !== undefined) result.traces = traces;
	if (counts?.vias !== undefined) result.viaCount = counts.vias;
	else if (vias !== undefined) result.vias = vias;
	return { ...s, result } as T;
}
