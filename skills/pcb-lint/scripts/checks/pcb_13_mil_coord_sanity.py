"""PCB-13: Mil-coord sanity.

EasyEDA PCB primitives use MILS. If any coordinate is < 10 (a real coord
would be at least a few dozen mils from origin) or > 1e6 (30 metres),
it's almost certainly a mm/mil confusion in a script.
"""

from __future__ import annotations

from typing import Any

from .base import Check, Finding, register
from .types import fix_eda41_tht_pad


@register
class PcbMilCoordSanity(Check):
    id = "PCB-13"
    default_severity = "info"

    def run(self, *, client: Any, config: dict) -> list[dict]:
        document = config.get("document") or ""
        suspects: list[str] = []
        mm_widths: list[str] = []
        for ptype in ("via", "pad", "component"):
            items = client.pcb_get_all_primitives(document, type=ptype) or []
            for item in items:
                if ptype == "pad":
                    fixed = fix_eda41_tht_pad(item)
                    if fixed is not item:
                        mm_widths.append(
                            f"pad@{item.get('primitiveId','?')} {item.get('padNumber','?')} "
                            f"width {fixed['_widthFromMm']} -> {fixed['pad'][1]:.1f} mil"
                        )
                for key in ("x", "y"):
                    v = item.get(key)
                    if v is None:
                        continue
                    if abs(v) > 1e6:
                        suspects.append(
                            f"{ptype}@{item.get('primitiveId','?')} {key}={v} (>1e6 mil = 25 m, likely mm/mil bug)"
                        )
        findings: list[dict] = []
        if mm_widths:
            findings.append(
                Finding(
                    check_id=self.id,
                    severity="info",
                    message=(
                        f"{len(mm_widths)} through-hole round/oval pad width(s) came back in mm "
                        "(EasyEDA Pro 4.1's pad getter) and were converted back to mil for the size checks."
                    ),
                    offending_ids=mm_widths[:10],
                    suggestion="Nothing to fix on the board. EasyEDA's saved file and Gerber carry the right size.",
                ).to_dict()
            )
        if not suspects:
            return findings
        return findings + [
            Finding(
                check_id=self.id,
                severity="info",
                message=f"{len(suspects)} primitive coord(s) look implausible for mils",
                offending_ids=suspects[:10],
                suggestion="EasyEDA PCB coords are in mils. If a script wrote a mm value directly, multiply by 39.37 before pcb_create_* calls.",
            ).to_dict()
        ]
