from __future__ import annotations

from conftest import MockMCPClient, run_check

from checks.sch_01_erc import SchErc


def test_erc_passes_on_clean_drc():
    client = MockMCPClient(drc={"passed": True, "errors": []})
    assert run_check(SchErc, client) == []


def test_erc_flags_errors():
    client = MockMCPClient(drc={
        "passed": False,
        "errors": [
            {"message": "unconnected pin", "location": "U1.3"},
            {"message": "driver-driver conflict", "location": "SIG_OUT"},
        ],
    })
    findings = run_check(SchErc, client)
    assert len(findings) == 1
    f = findings[0]
    assert f["check_id"] == "SCH-01"
    assert f["severity"] == "error"
    assert "2 error" in f["message"]
    assert "U1.3" in f["offending_ids"]


def test_erc_surfaces_warnings_as_info_when_present():
    client = MockMCPClient(drc={
        "passed": True,
        "errors": [],
        "warnings": [{"message": "power flag missing", "location": "3V3"}],
    })
    findings = run_check(SchErc, client)
    assert len(findings) == 1
    assert findings[0]["severity"] == "info"


def test_erc_handles_missing_warnings_key():
    """Live fork builds may return {passed, errors} only with no warnings key."""
    client = MockMCPClient(drc={"passed": True, "errors": []})
    assert run_check(SchErc, client) == []


def test_erc_grouped_warnings_are_info_not_errors():
    """EasyEDA Pro 3.2.209 grouped shape: one category record with a count."""
    client = MockMCPClient(drc={
        "passed": False,
        "errors": [{"type": "warn", "count": 9}],
        "summary": {"entries": 1, "total": 9, "byType": {"warn": 9}},
    })
    findings = run_check(SchErc, client)
    assert len(findings) == 1
    assert findings[0]["severity"] == "info"
    assert "9 warning" in findings[0]["message"]


def _rec(kind, rule, name):
    return {"type": kind, "rule": rule, "primitives": [{"primitiveId": "e1", "sheet": "s1", "name": name}]}


def test_erc_per_violation_records_capped_count_from_summary():
    """EasyEDA Pro 4.1 shape: one record per violation, list capped by maxErrors."""
    client = MockMCPClient(drc={
        "passed": False,
        "errors": [_rec("warn", "NETOBJECTONGRID", f"N{i}") for i in range(5)],
        "summary": {"entries": 156, "total": 156, "byType": {"warn": 156},
                    "byRule": {"NETOBJECTONGRID": 150, "SHOWDANDLING": 6}},
        "truncated": {"shown": 5, "total": 156, "omitted": 151},
    })
    findings = run_check(SchErc, client)
    assert [f["severity"] for f in findings] == ["info"]
    msg = findings[0]["message"]
    assert "156 warning" in msg
    assert "NETOBJECTONGRID 150" in msg
    assert "5 of 156" in msg
    assert findings[0]["offending_ids"][0] == "NETOBJECTONGRID: N0"


def test_erc_per_violation_records_split_errors_from_warnings():
    client = MockMCPClient(drc={
        "passed": False,
        "errors": [_rec("error", "PINCONFLICT", "U1.3"), _rec("warn", "SHOWDANDLING", "$1N5")],
        "summary": {"total": 2, "byType": {"error": 1, "warn": 1}},
    })
    findings = run_check(SchErc, client)
    assert [f["severity"] for f in findings] == ["error", "info"]
    assert "1 error" in findings[0]["message"]
    assert findings[0]["offending_ids"] == ["PINCONFLICT: U1.3"]
    assert "1 warning" in findings[1]["message"]


def test_erc_unknown_record_type_is_an_error():
    client = MockMCPClient(drc={"passed": False, "errors": [_rec("mystery", "NEWRULE", "X1")]})
    findings = run_check(SchErc, client)
    assert findings[0]["severity"] == "error"
