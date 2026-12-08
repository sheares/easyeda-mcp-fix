"""What the bridge and EasyEDA Pro 4.1 hand pcb-lint, and how the checks read it.

- pcb_run_drc returns an object ({passed, errors, summary, truncated, note}),
  not a bare list; a clean 4.1 board gives {passed: true, errors: []}.
- EasyEDA Pro 4.1 reports a through-hole ELLIPSE or OVAL pad's width in mm
  (height, hole and position stay in mil).
- A failed ERC that lists nothing, and byType keys outside warn / info.

Synthetic data only.
"""

from __future__ import annotations

from conftest import MockMCPClient, run_check

from checks.pcb_01_drc import PcbDrc
from checks.pcb_08_annular_ring import PcbAnnularRing
from checks.pcb_13_mil_coord_sanity import PcbMilCoordSanity
from checks.pcb_21_edge_clearance import PcbEdgeClearance
from checks.sch_01_erc import SchErc
from checks.types import fix_eda41_tht_pad, pad_annular_ring_mil


def _tht(pid, shape, width, height, hole, *, x=1000.0, y=1000.0, plated=True):
    return {"primitiveId": pid, "layer": 12, "padNumber": "1", "x": x, "y": y, "net": "N1",
            "pad": [shape, width, height], "hole": hole, "metallization": plated}


# ---------- the pad width fix ----------

def test_fix_converts_a_41_round_pad():
    pad = _tht("p1", "ELLIPSE", 1.7, 66.9, ["ROUND", 39.3701])
    fixed = fix_eda41_tht_pad(pad)
    assert fixed is not pad
    assert abs(fixed["pad"][1] - 66.929) < 0.01
    assert fixed["pad"][2] == 66.9
    assert fixed["_widthFromMm"] == 1.7
    assert pad["pad"][1] == 1.7  # the input is not changed


def test_fix_converts_an_unplated_hole_the_size_of_its_pad():
    fixed = fix_eda41_tht_pad(_tht("h1", "ELLIPSE", 2.7, 106.3, ["ROUND", 106.2992], plated=False))
    assert abs(fixed["pad"][1] - 106.299) < 0.01


def test_fix_converts_an_oval_pad_on_a_slot():
    fixed = fix_eda41_tht_pad(_tht("s1", "OVAL", 1.2, 70.9, ["SLOT", 31.496, 47.244]))
    assert abs(fixed["pad"][1] - 47.244) < 0.01


def test_fix_leaves_mil_widths_alone():
    """A build that reports mil (3.2, or 4.1 once EasyEDA fixes it) passes through."""
    pad = _tht("p1", "ELLIPSE", 66.9, 66.9, ["ROUND", 39.3701])
    assert fix_eda41_tht_pad(pad) is pad


def test_fix_leaves_rect_smd_and_polygon_pads_alone():
    rect = _tht("r1", "RECT", 66.9, 66.9, ["ROUND", 39.3701])
    rect["pad"].append(0)
    smd = {"primitiveId": "s1", "layer": 1, "pad": ["ELLIPSE", 1.7, 66.9], "hole": None}
    poly = {"primitiveId": "g1", "layer": 12, "pad": ["POLYGON", [0, 0, "L", 10, 0]], "hole": ["ROUND", 20]}
    for pad in (rect, smd, poly):
        assert fix_eda41_tht_pad(pad) is pad


def test_fix_leaves_a_pad_smaller_than_its_hole_in_either_unit_alone():
    """Not the 4.1 pattern (even as mm it is smaller than the hole): left for the checks to flag."""
    pad = _tht("p1", "ELLIPSE", 0.5, 66.9, ["ROUND", 39.3701])
    assert fix_eda41_tht_pad(pad) is pad


def test_fix_leaves_a_faulty_mil_pad_narrower_than_its_slot_alone():
    """3.2-style mil: 30 mil wide on a 35 mil slot is a real fault, not a 4.1 mm width."""
    pad = _tht("s1", "OVAL", 30, 100, ["SLOT", 35, 80])
    assert fix_eda41_tht_pad(pad) is pad


def test_pcb08_flags_a_faulty_mil_pad_narrower_than_its_slot():
    client = MockMCPClient(pcb_primitives={"via": [], "pad": [_tht("s1", "OVAL", 30, 100, ["SLOT", 35, 80])]})
    findings = run_check(PcbAnnularRing, client, {"class": 2})
    assert len(findings) == 1 and findings[0]["severity"] == "error"


def test_annular_ring_reads_41_widths():
    ring = pad_annular_ring_mil(_tht("p1", "ELLIPSE", 1.7, 66.9, ["ROUND", 39.3701]))
    assert abs(ring - (66.9 - 39.3701) / 2) < 0.01  # the smaller side: 66.9 tall, 66.93 wide


# ---------- PCB-08 ----------

def test_pcb08_passes_41_through_hole_pads():
    pads = [
        _tht("p1", "ELLIPSE", 1.7, 66.9, ["ROUND", 39.3701]),
        _tht("p2", "OVAL", 1.2, 78.7, ["SLOT", 31.496, 59.055]),
        _tht("p3", "OVAL", 1, 59.1, ["ROUND", 23.622]),
    ]
    client = MockMCPClient(pcb_primitives={"via": [], "pad": pads})
    assert run_check(PcbAnnularRing, client, {"class": 2}) == []


def test_pcb08_still_flags_a_thin_ring_given_in_41_units():
    """1.1 mm pad on a 1.0 mm drill: 0.05 mm (2 mil) ring, below Class 2."""
    client = MockMCPClient(pcb_primitives={"via": [], "pad": [_tht("p1", "ELLIPSE", 1.1, 43.3, ["ROUND", 39.3701])]})
    findings = run_check(PcbAnnularRing, client, {"class": 2})
    assert len(findings) == 1 and findings[0]["severity"] == "error"


# ---------- PCB-21 ----------

def _outline():
    return [
        {"primitiveId": "o1", "layer": 11, "startX": 0, "startY": 0, "endX": 2000, "endY": 0},
        {"primitiveId": "o2", "layer": 11, "startX": 2000, "startY": 0, "endX": 2000, "endY": 1500},
        {"primitiveId": "o3", "layer": 11, "startX": 2000, "startY": 1500, "endX": 0, "endY": 1500},
        {"primitiveId": "o4", "layer": 11, "startX": 0, "startY": 1500, "endX": 0, "endY": 0},
    ]


def test_pcb21_sees_a_41_pad_at_its_real_size():
    """106 mil pad centred 55 mil from the edge: its copper is 2 mil from the edge."""
    pad = _tht("h1", "ELLIPSE", 2.7, 106.3, ["ROUND", 80.0], x=55.0, y=750.0)
    client = MockMCPClient(pcb_primitives={"track": _outline(), "pad": [pad], "via": [], "pour": [],
                                           "region": [], "line": []})
    findings = run_check(PcbEdgeClearance, client)
    assert any(f["severity"] in ("error", "warn") and "h1" in " ".join(f["offending_ids"]) for f in findings)


# ---------- PCB-13 ----------

def test_pcb13_reports_converted_widths():
    client = MockMCPClient(pcb_primitives={
        "via": [], "component": [],
        "pad": [_tht("p1", "ELLIPSE", 1.7, 66.9, ["ROUND", 39.3701]),
                _tht("p2", "ELLIPSE", 66.9, 66.9, ["ROUND", 39.3701])],
    })
    findings = run_check(PcbMilCoordSanity, client)
    assert len(findings) == 1
    assert findings[0]["severity"] == "info"
    assert findings[0]["message"].startswith("1 through-hole")


# ---------- PCB-01 ----------

def test_pcb01_clean_41_object():
    assert run_check(PcbDrc, MockMCPClient(pcb_drc={"passed": True, "errors": []})) == []


def test_pcb01_boolean_only_pass():
    assert run_check(PcbDrc, MockMCPClient(pcb_drc={"passed": True, "note": "pass/fail only"})) == []


def test_pcb01_counts_from_summary_when_capped():
    drc = {
        "passed": False,
        "errors": [{"category": "Clearance", "kind": "Track to Pad", "objects": ["T1", "P1"], "at": {"x": 1, "y": 2}}],
        "summary": {"entries": 2, "total": 340, "byType": {"Clearance": 340}},
        "truncated": {"shown": 1, "total": 340, "omitted": 339},
        "note": "Most violations are copper pour fill",
    }
    findings = run_check(PcbDrc, MockMCPClient(pcb_drc=drc))
    assert len(findings) == 1
    f = findings[0]
    assert f["severity"] == "error"
    assert "340 violation" in f["message"] and "1 of 340" in f["message"] and "pour" in f["message"]
    assert f["offending_ids"] == ["Clearance › Track to Pad: T1, P1 at (1, 2)"]


def test_pcb01_failed_with_nothing_listed_is_an_error():
    findings = run_check(PcbDrc, MockMCPClient(pcb_drc={"passed": False, "note": "pass/fail only"}))
    assert len(findings) == 1 and findings[0]["severity"] == "error"
    assert "listed no violations" in findings[0]["message"]


def test_pcb01_bare_bool_false_is_an_error():
    client = MockMCPClient()
    client._pcb_drc = False  # the mock's constructor turns a falsy value into []
    findings = run_check(PcbDrc, client)
    assert len(findings) == 1 and findings[0]["severity"] == "error"


def test_pcb01_unreadable_result_is_not_a_pass():
    findings = run_check(PcbDrc, MockMCPClient(pcb_drc="timeout"))
    assert len(findings) == 1 and "not checked" in findings[0]["message"]


def test_pcb01_grouped_counts():
    drc = {"passed": False, "errors": [{"type": "Clearance", "count": 4}],
           "summary": {"entries": 1, "total": 4, "byType": {"Clearance": 4}}}
    findings = run_check(PcbDrc, MockMCPClient(pcb_drc=drc))
    assert "4 violation" in findings[0]["message"]


# ---------- SCH-01 gaps ----------

def test_sch01_failed_with_nothing_listed_is_an_error():
    findings = run_check(SchErc, MockMCPClient(drc={"passed": False}))
    assert len(findings) == 1 and findings[0]["severity"] == "error"
    assert "listed nothing" in findings[0]["message"]


def test_sch01_unknown_types_past_the_cap_count_as_errors():
    drc = {
        "passed": False,
        "errors": [{"type": "warn", "rule": "R1", "primitives": [{"name": "A"}]}],
        "summary": {"entries": 3, "total": 3, "byType": {"warn": 1, "unknown": 1, "critical": 1}},
        "truncated": {"shown": 1, "total": 3, "omitted": 2},
    }
    findings = run_check(SchErc, MockMCPClient(drc=drc))
    errors = [f for f in findings if f["severity"] == "error"]
    assert len(errors) == 1 and "2 error(s)" in errors[0]["message"]
