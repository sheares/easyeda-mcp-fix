"""PCB-01: DRC clean.

The MCP's pcb_run_drc result has come in these shapes:

- the bridge since v1.7.0: {passed, errors?: [...], summary?: {total, byType,
  byKind?}, truncated?, note?}; on EasyEDA Pro 4.1 a clean board gives
  {passed: true, errors: []}. errors holds compact violations
  ({category, kind, rule, objects, layer, at, message}), at most maxErrors of
  them; summary.total counts every one;
- older bridges: a bare list of violation dicts, [] if clean;
- EasyEDA builds that only return pass/fail: {passed, note} (or a bare bool),
  with no detail.

Any violation, or a failed DRC with nothing listed, is an error. A result
that can't be read is reported as not checked, never as clean.
"""

from __future__ import annotations

from typing import Any

from .base import Check, Finding, register

SUGGESTION = "Open the DRC panel in EDA Pro and clear each entry before generating the fab package."


def _label(v: Any) -> str:
    if not isinstance(v, dict):
        return str(v)
    if v.get("category") or v.get("kind"):
        head = " › ".join(str(x) for x in (v.get("category"), v.get("kind")) if x)
        objs = v.get("objects") or []
        at = v.get("at") if isinstance(v.get("at"), dict) else None
        where = f" at ({at.get('x')}, {at.get('y')})" if at else ""
        return f"{head}: {', '.join(str(o) for o in objs[:3])}{where}" if objs else f"{head}{where}"
    if "count" in v and "type" in v:
        return f"{v.get('type')} x{v.get('count')}"
    return str(v.get("id") or v.get("location") or v.get("message") or "?")


def _count(v: Any) -> int:
    if isinstance(v, dict) and isinstance(v.get("count"), (int, float)) and "category" not in v:
        return int(v["count"])
    return 1


@register
class PcbDrc(Check):
    id = "PCB-01"
    default_severity = "error"

    def run(self, *, client: Any, config: dict) -> list[dict]:
        document = config.get("document") or ""
        raw = client.pcb_run_drc(document, verbose=True)

        note = ""
        truncated = None
        if isinstance(raw, bool):
            passed, records, total = raw, [], 0
        elif isinstance(raw, list):
            records = raw
            total = sum(_count(v) for v in raw)
            passed = total == 0
        elif isinstance(raw, dict) and "passed" in raw:
            records = [r for r in (raw.get("errors") or [])]
            summary = raw.get("summary") if isinstance(raw.get("summary"), dict) else {}
            listed = sum(_count(v) for v in records)
            total = max(int(summary.get("total") or 0), listed)
            passed = bool(raw.get("passed")) and total == 0
            note = str(raw.get("note") or "")
            truncated = raw.get("truncated") if isinstance(raw.get("truncated"), dict) else None
        else:
            return [
                Finding(
                    check_id=self.id,
                    severity="error",
                    message=f"PCB DRC result not readable ({type(raw).__name__}); DRC not checked.",
                    offending_ids=[],
                    suggestion="Run DRC in EDA Pro and read the panel.",
                ).to_dict()
            ]

        if passed:
            return []
        if total == 0:
            return [
                Finding(
                    check_id=self.id,
                    severity="error",
                    message="PCB DRC did not pass but listed no violations (this EasyEDA build gives pass/fail only)."
                    + (f" {note}" if note else ""),
                    offending_ids=[],
                    suggestion=SUGGESTION,
                ).to_dict()
            ]
        extra = ""
        if truncated and truncated.get("omitted"):
            extra += f" The tool listed {truncated.get('shown')} of {truncated.get('total')}; the count is from its summary."
        if note:
            extra += f" {note}"
        return [
            Finding(
                check_id=self.id,
                severity="error",
                message=f"PCB DRC reports {total} violation(s).{extra}",
                offending_ids=[_label(v) for v in records[:20]],
                suggestion=SUGGESTION,
            ).to_dict()
        ]
