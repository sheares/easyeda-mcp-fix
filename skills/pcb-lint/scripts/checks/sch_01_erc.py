"""SCH-01: ERC clean.

The MCP's sch_run_drc result has come in three shapes:

- older builds: {passed, errors: [{message, location|net}], warnings?: [...]},
  every entry in `errors` an error;
- EasyEDA Pro 3.2.209: grouped categories, {errors: [{type: "warn", count: 4}]};
- EasyEDA Pro 4.1: one record per violation, {errors: [{type, rule,
  primitives: [{primitiveId, sheet, name}]}]}, capped by the tool's maxErrors,
  with summary.byType / summary.byRule counting every finding.

Records that carry a `type` are split by it (error / warn / info); records
without one, or with a type not listed here, are errors. Totals come from
summary.byType when the tool sent it (its "unknown" and any unlisted type
count as errors), so a capped list still reports the real count. A failed
ERC that lists nothing (builds that give pass/fail only) is an error too.
"""

from __future__ import annotations

from typing import Any

from .base import Check, Finding, register

ERROR_TYPES = {"error", "fatal"}
WARN_TYPES = {"warn", "warning"}
INFO_TYPES = {"info", "information", "notice"}


def _kind(record: dict) -> str:
    t = str(record.get("type", "")).strip().lower()
    if not t:
        return "error"
    if t in ERROR_TYPES:
        return "error"
    if t in WARN_TYPES:
        return "warn"
    if t in INFO_TYPES:
        return "info"
    return "error"  # unknown type: never let it pass quietly


def _label(record: dict) -> str:
    """A short id for one record: a 4.1 rule and its objects, a 3.2.209 group, or a legacy location."""
    rule = record.get("rule")
    prims = record.get("primitives")
    if rule:
        names = [str(p.get("name") or p.get("primitiveId") or "?") for p in (prims or []) if isinstance(p, dict)]
        shown = ", ".join(names[:5]) + (f" (+{len(names) - 5})" if len(names) > 5 else "")
        return f"{rule}: {shown}" if shown else str(rule)
    if "count" in record and "type" in record:
        return f"{record.get('type')} x{record.get('count')}"
    return str(record.get("location") or record.get("net") or record.get("message") or "?")


def _count(record: dict) -> int:
    c = record.get("count")
    return int(c) if isinstance(c, (int, float)) and "rule" not in record else 1


def _by_type_total(by_type: dict, kind: str) -> int | None:
    """Findings of one kind in summary.byType; any type that is not warn or info counts as an error."""
    if not isinstance(by_type, dict):
        return None
    total = 0
    for k, v in by_type.items():
        if not isinstance(v, (int, float)):
            continue
        name = str(k).strip().lower()
        k_kind = "warn" if name in WARN_TYPES else "info" if name in INFO_TYPES else "error"
        if k_kind == kind:
            total += int(v)
    return total


@register
class SchErc(Check):
    id = "SCH-01"
    default_severity = "error"

    def run(self, *, client: Any, config: dict) -> list[dict]:
        document = config.get("document") or ""
        drc = client.sch_run_drc(document) or {}
        records = [r for r in (drc.get("errors") or []) if isinstance(r, dict)]
        legacy_warnings = [w for w in (drc.get("warnings") or []) if isinstance(w, dict)]
        summary = drc.get("summary") if isinstance(drc.get("summary"), dict) else {}
        by_type = summary.get("byType") if isinstance(summary.get("byType"), dict) else None
        by_rule = summary.get("byRule") if isinstance(summary.get("byRule"), dict) else None
        truncated = drc.get("truncated") if isinstance(drc.get("truncated"), dict) else None

        groups: dict[str, list[dict]] = {"error": [], "warn": [], "info": []}
        for r in records:
            groups[_kind(r)].append(r)
        groups["warn"].extend(legacy_warnings)

        def total(kind: str) -> int:
            listed = sum(_count(r) for r in groups[kind])
            if by_type is not None:
                counted = _by_type_total(by_type, kind)
                if counted is not None:
                    return max(counted, listed)
            return listed

        n_err = total("error")
        n_warn = total("warn")
        n_info = total("info")
        rules = ""
        if by_rule:
            rules = " By rule: " + ", ".join(f"{k} {v}" for k, v in sorted(by_rule.items(), key=lambda kv: -kv[1])) + "."
        capped = ""
        if truncated and truncated.get("omitted"):
            capped = f" The tool listed {truncated.get('shown')} of {truncated.get('total')} records; the count is from its summary."

        findings: list[dict] = []
        if drc.get("passed") is False and not (n_err or n_warn or n_info):
            findings.append(
                Finding(
                    check_id=self.id,
                    severity="error",
                    message="ERC did not pass but listed nothing (this EasyEDA build gives pass/fail only).",
                    offending_ids=[],
                    suggestion="Open the schematic ERC panel in EDA Pro and read the entries.",
                ).to_dict()
            )
        if n_err:
            findings.append(
                Finding(
                    check_id=self.id,
                    severity="error",
                    message=f"ERC reports {n_err} error(s).{capped}",
                    offending_ids=[_label(r) for r in groups["error"]],
                    suggestion="Open the schematic ERC panel in EDA Pro and clear each entry before proceeding to layout.",
                ).to_dict()
            )
        if n_warn or n_info:
            parts = []
            if n_warn:
                parts.append(f"{n_warn} warning(s)")
            if n_info:
                parts.append(f"{n_info} info item(s)")
            findings.append(
                Finding(
                    check_id=self.id,
                    severity="info",
                    message=f"ERC reports {' and '.join(parts)}.{rules}{capped if not n_err else ''}",
                    offending_ids=[_label(r) for r in groups["warn"] + groups["info"]],
                    suggestion="Review each ERC warning; fix or document a waiver.",
                ).to_dict()
            )
        return findings
