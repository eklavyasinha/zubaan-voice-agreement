from __future__ import annotations

from datetime import datetime, timezone
from fastapi.testclient import TestClient

from backend.clock import ManualClock
from backend.config import Settings
from backend.database import Database
from backend.main import create_app


def _setup_app(tmp_path):
    clock = ManualClock(datetime(2026, 11, 20, 9, 0, 0, tzinfo=timezone.utc))
    db_path = str(tmp_path / "integration.db")
    settings = Settings(
        gemini_api_key="",
        zubaan_db_path=db_path,
        zubaan_ttl_days=7,
        zubaan_static_dir=str(tmp_path / "none"),
    )
    db = Database(db_path, clock=clock, ttl_days=7)
    app = create_app(settings=settings, clock=clock, db=db)
    return TestClient(app)


def test_full_end_to_end_agreement_with_match_mismatch_correction_and_not_agreed(tmp_path):
    client = _setup_app(tmp_path)

    # 1. Worker creates agreement after consent & passes freedom check
    w_create = client.post("/api/agreements", json={"role": "worker", "language": "hi", "consent_accepted": True}).json()
    code = w_create["code"]
    w_tok = w_create["role_token"]
    w_hdr = {"Authorization": f"Bearer {w_tok}"}

    assert client.post(f"/api/agreements/{code}/freedom-check", json={"status": "free"}, headers=w_hdr).status_code == 200

    # 2. Employer joins with joining code + consent & passes freedom check
    e_join = client.post("/api/agreements/join", json={"code": code, "role": "employer", "language": "en", "consent_accepted": True}).json()
    e_tok = e_join["role_token"]
    e_hdr = {"Authorization": f"Bearer {e_tok}"}
    assert client.post(f"/api/agreements/{code}/freedom-check", json={"status": "free"}, headers=e_hdr).status_code == 200

    # 3. Worker answers all 7 terms (with explicit confirmation)
    w_terms = [
        ("salary", "concrete", {"amount_inr": 12000, "explicit_zero": False}),
        ("hours", "concrete", {"daily_hours": 8.0}),
        ("weekly_off", "concrete", {"no_weekly_off": False, "days": ["sun"]}),
        ("paid_leave", "concrete", {"days_per_month": 2}),
        ("duties", "concrete", {"categories": ["cooking", "utensils"], "other_text": None}),
        ("advance", "vague", None),
        ("notice_period", "concrete", {"days": 30, "normalized_from_months": True, "original_months": 1.0}),
    ]
    for k, st, val in w_terms:
        r = client.post(
            f"/api/agreements/{code}/terms",
            json={"term_key": k, "status": st, "value": val, "explicit_confirmed": True},
            headers=w_hdr,
        )
        assert r.status_code == 200

    # 4. Employer answers all 7 terms:
    # - salary mismatches (10000 vs 12000)
    # - hours matches (8.0)
    # - weekly_off matches (Sunday)
    # - paid_leave mismatches (1 vs 2) -> will end Not Agreed
    # - duties matches
    # - advance concrete vs worker vague -> VAGUE
    # - notice_period missing -> MISSING
    e_terms = [
        ("salary", "concrete", {"amount_inr": 10000, "explicit_zero": False}),
        ("hours", "concrete", {"daily_hours": 8.0}),
        ("weekly_off", "concrete", {"no_weekly_off": False, "days": ["sun"]}),
        ("paid_leave", "concrete", {"days_per_month": 1}),
        ("duties", "concrete", {"categories": ["cooking", "utensils"], "other_text": None}),
        ("advance", "concrete", {"amount_inr": 0, "repayment_method": "none"}),
        ("notice_period", "missing", None),
    ]
    for k, st, val in e_terms:
        r = client.post(
            f"/api/agreements/{code}/terms",
            json={"term_key": k, "status": st, "value": val, "explicit_confirmed": True},
            headers=e_hdr,
        )
        assert r.status_code == 200

    # 5. Complete both collections
    assert client.post(f"/api/agreements/{code}/complete-collection", headers=w_hdr).status_code == 200
    comp_res = client.post(f"/api/agreements/{code}/complete-collection", headers=e_hdr).json()
    assert comp_res["disclosure_allowed"] is True
    assert comp_res["summary_available"] is False

    by_key = {row["term_key"]: row for row in comp_res["comparison_terms"]}
    assert by_key["hours"]["state"] == "PROPOSED"
    assert by_key["salary"]["state"] == "MISMATCH"
    assert by_key["advance"]["state"] == "VAGUE"
    assert by_key["notice_period"]["state"] == "MISSING"

    # 6. Confirm the matching terms (hours, weekly_off, duties) on v1
    for mk in ("hours", "weekly_off", "duties"):
        assert client.post(
            f"/api/agreements/{code}/terms/{mk}/decision",
            json={"proposal_version": 1, "decision": "yes"},
            headers=w_hdr,
        ).status_code == 200
        dec_e = client.post(
            f"/api/agreements/{code}/terms/{mk}/decision",
            json={"proposal_version": 1, "decision": "yes"},
            headers=e_hdr,
        ).json()
        row = {r["term_key"]: r for r in dec_e["comparison_terms"]}[mk]
        assert row["state"] == "CONFIRMED"

    # 7. Clarify salary: both converge on 11000 -> PROPOSED v1 -> Employer rejects -> Worker corrects to 11200 -> both confirm v2!
    assert client.post(
        f"/api/agreements/{code}/terms/salary/clarify",
        json={"action": "propose", "value": {"amount_inr": 11000, "explicit_zero": False}, "explicit_confirmed": True},
        headers=w_hdr,
    ).status_code == 200
    sal_prop = client.post(
        f"/api/agreements/{code}/terms/salary/clarify",
        json={"action": "propose", "value": {"amount_inr": 11000, "explicit_zero": False}, "explicit_confirmed": True},
        headers=e_hdr,
    ).json()
    sal_row = {r["term_key"]: r for r in sal_prop["comparison_terms"]}["salary"]
    assert sal_row["state"] == "PROPOSED"
    assert sal_row["proposal_version"] == 1

    # Employer rejects v1
    rej = client.post(
        f"/api/agreements/{code}/terms/salary/decision",
        json={"proposal_version": 1, "decision": "no"},
        headers=e_hdr,
    ).json()
    assert {r["term_key"]: r for r in rej["comparison_terms"]}["salary"]["state"] == "AWAITING_CORRECTION"

    # Worker proposes correction 11200 -> v2
    corr = client.post(
        f"/api/agreements/{code}/terms/salary/correct",
        json={"proposal_version": 1, "action": "propose", "value": {"amount_inr": 11200, "explicit_zero": False}, "explicit_confirmed": True},
        headers=w_hdr,
    ).json()
    sal_v2 = {r["term_key"]: r for r in corr["comparison_terms"]}["salary"]
    assert sal_v2["state"] == "PROPOSED"
    assert sal_v2["proposal_version"] == 2
    assert sal_v2["worker_decision"] is None

    # Both confirm v2
    assert client.post(f"/api/agreements/{code}/terms/salary/decision", json={"proposal_version": 2, "decision": "yes"}, headers=w_hdr).status_code == 200
    sal_conf = client.post(f"/api/agreements/{code}/terms/salary/decision", json={"proposal_version": 2, "decision": "yes"}, headers=e_hdr).json()
    assert {r["term_key"]: r for r in sal_conf["comparison_terms"]}["salary"]["state"] == "CONFIRMED"

    # 8. paid_leave diverges during clarification -> NOT_AGREED
    client.post(f"/api/agreements/{code}/terms/paid_leave/clarify", json={"action": "propose", "value": {"days_per_month": 2}, "explicit_confirmed": True}, headers=w_hdr)
    pl = client.post(f"/api/agreements/{code}/terms/paid_leave/clarify", json={"action": "propose", "value": {"days_per_month": 1}, "explicit_confirmed": True}, headers=e_hdr).json()
    assert {r["term_key"]: r for r in pl["comparison_terms"]}["paid_leave"]["state"] == "NOT_AGREED"

    # 9. advance (VAGUE) converges on no advance -> both confirm
    client.post(f"/api/agreements/{code}/terms/advance/clarify", json={"action": "propose", "value": {"amount_inr": 0, "repayment_method": "none"}, "explicit_confirmed": True}, headers=w_hdr)
    client.post(f"/api/agreements/{code}/terms/advance/clarify", json={"action": "propose", "value": {"amount_inr": 0, "repayment_method": "none"}, "explicit_confirmed": True}, headers=e_hdr)
    client.post(f"/api/agreements/{code}/terms/advance/decision", json={"proposal_version": 1, "decision": "yes"}, headers=w_hdr)
    client.post(f"/api/agreements/{code}/terms/advance/decision", json={"proposal_version": 1, "decision": "yes"}, headers=e_hdr)

    # 10. notice_period (MISSING) explicitly marked Not Agreed by worker
    final_state = client.post(
        f"/api/agreements/{code}/terms/notice_period/clarify",
        json={"action": "not_agreed"},
        headers=w_hdr,
    ).json()

    assert final_state["all_resolved"] is True
    assert final_state["summary_available"] is True
    summary = final_state["summary"]
    assert summary["counts"] == {"confirmed": 5, "not_agreed": 2, "unresolved": 0}
    assert summary["disclaimer_en"] == "This is a record of what both people confirmed. It is not a legal contract or legal advice."


def test_demo_mode_and_early_end_never_confirms_unresolved_terms(tmp_path):
    client = _setup_app(tmp_path)

    cap = client.get("/api/capabilities").json()
    assert cap["ai_available"] is False
    assert cap["ai_mode"] == "deterministic_fallback"

    health = client.get("/api/health").json()
    assert health["status"] == "ok"

    demo = client.post(
        "/api/demo/start",
        json={"scenario": "balanced_mix", "worker_language": "hi", "employer_language": "en"},
    ).json()
    assert demo["is_demo"] is True
    code = demo["code"]
    w_hdr = {"Authorization": f"Bearer {demo['worker_token']}"}
    e_hdr = {"Authorization": f"Bearer {demo['employer_token']}"}

    # Confirm only hours; leave remaining terms unresolved and end early
    client.post(f"/api/agreements/{code}/terms/hours/decision", json={"proposal_version": 1, "decision": "yes"}, headers=w_hdr)
    client.post(f"/api/agreements/{code}/terms/hours/decision", json={"proposal_version": 1, "decision": "yes"}, headers=e_hdr)

    early = client.post(f"/api/agreements/{code}/end-early", json={"confirm_end_early": True}, headers=w_hdr).json()
    assert early["summary_available"] is True
    summary = early["summary"]
    assert summary["ended_early"] is True
    assert summary["is_complete"] is False
    assert summary["counts"]["confirmed"] == 1
    assert summary["counts"]["not_agreed"] == 6
    # Confirmed term stayed confirmed; unconfirmed terms were NOT silently confirmed!
    by_term = {t["term_key"]: t for t in summary["terms"]}
    assert by_term["hours"]["summary_status"] == "CONFIRMED"
    assert by_term["weekly_off"]["summary_status"] == "NOT_AGREED"
    assert by_term["salary"]["summary_status"] == "NOT_AGREED"


def test_additional_terms_privacy_comparison_and_persistence(tmp_path):
    client = _setup_app(tmp_path)
    w_create = client.post("/api/agreements", json={"role": "worker", "language": "hi", "consent_accepted": True}).json()
    code = w_create["code"]
    w_hdr = {"Authorization": f"Bearer {w_create['role_token']}"}
    assert client.post(f"/api/agreements/{code}/freedom-check", json={"status": "free"}, headers=w_hdr).status_code == 200

    e_join = client.post("/api/agreements/join", json={"code": code, "role": "employer", "language": "en", "consent_accepted": True}).json()
    e_hdr = {"Authorization": f"Bearer {e_join['role_token']}"}
    assert client.post(f"/api/agreements/{code}/freedom-check", json={"status": "free"}, headers=e_hdr).status_code == 200

    # Must explicitly confirm before adding an additional term
    bad = client.post(
        f"/api/agreements/{code}/additional-terms",
        json={"text": "Public holidays paid", "language": "en", "explicit_confirmed": False},
        headers=w_hdr,
    )
    assert bad.status_code == 400

    add_w = client.post(
        f"/api/agreements/{code}/additional-terms",
        json={"text": "Afternoon tea break for 20 minutes", "language": "en", "explicit_confirmed": True},
        headers=w_hdr,
    ).json()
    assert len(add_w["my_additional_terms"]) == 1

    # Employer MUST NOT see worker's private additional term before both complete collection
    e_state_early = client.get(f"/api/agreements/{code}/state", headers=e_hdr).json()
    assert e_state_early["my_additional_terms"] == []
    assert e_state_early["comparison_additional_terms"] is None

    # Complete both collections cleanly (all core 7 missing + worker additional term)
    client.post(f"/api/agreements/{code}/complete-collection", headers=w_hdr)
    comp = client.post(f"/api/agreements/{code}/complete-collection", headers=e_hdr).json()
    assert comp["disclosure_allowed"] is True
    assert comp["record_preview"] is not None
    assert len(comp["comparison_additional_terms"]) == 1
    item = comp["comparison_additional_terms"][0]
    assert item["state"] == "PROPOSED"
    assert item["proposal_version"] == 1

    # Employer proposes correction on the additional term -> v2 -> both confirm!
    client.post(
        f"/api/agreements/{code}/additional-terms/{item['id']}/decision",
        json={"proposal_version": 1, "decision": "no"},
        headers=e_hdr,
    )
    corr = client.post(
        f"/api/agreements/{code}/additional-terms/{item['id']}/correct",
        json={
            "proposal_version": 1,
            "action": "propose",
            "proposed_text": "15 minute afternoon tea break",
            "explicit_confirmed": True,
        },
        headers=e_hdr,
    ).json()
    item_v2 = corr["comparison_additional_terms"][0]
    assert item_v2["proposal_version"] == 2
    assert item_v2["proposed_text"] == "15 minute afternoon tea break"

    client.post(
        f"/api/agreements/{code}/additional-terms/{item['id']}/decision",
        json={"proposal_version": 2, "decision": "yes"},
        headers=w_hdr,
    )
    client.post(
        f"/api/agreements/{code}/additional-terms/{item['id']}/decision",
        json={"proposal_version": 2, "decision": "yes"},
        headers=e_hdr,
    )
    for key in ("salary", "hours", "weekly_off", "paid_leave", "duties", "advance", "notice_period"):
        client.post(f"/api/agreements/{code}/terms/{key}/clarify", json={"action": "not_agreed"}, headers=w_hdr)

    final_res = client.get(f"/api/agreements/{code}/state", headers=e_hdr).json()
    assert final_res["all_resolved"] is True
    assert final_res["summary_available"] is True
    assert len(final_res["summary"]["additional_terms"]) == 1
    assert final_res["summary"]["additional_terms"][0]["summary_status"] == "CONFIRMED"
    assert final_res["summary"]["additional_terms"][0]["text"] == "15 minute afternoon tea break"
    assert final_res["summary"]["counts"]["confirmed"] == 1


