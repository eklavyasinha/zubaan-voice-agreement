from __future__ import annotations

import pytest

from backend.models import TERM_KEYS, TermKey, TermState
from backend.state_machine import (
    StateTransitionError,
    TermRecord,
    finalize_collection_and_compare_if_ready,
    record_collection_answer,
    revise_proposal_version,
    submit_clarification_proposal,
    submit_correction_proposal,
    submit_proposal_decision,
)


def _fresh_terms() -> dict[TermKey, TermRecord]:
    return {k: TermRecord(term_key=k) for k in TERM_KEYS}  # type: ignore[misc]


def test_explicit_confirmation_required_on_collection():
    terms = _fresh_terms()
    with pytest.raises(StateTransitionError):
        record_collection_answer(
            term=terms["salary"],
            role="worker",
            role_completed=False,
            status="concrete",
            value={"amount_inr": 10000, "explicit_zero": False},
            vague_code=None,
            missing_reason=None,
            attempts=1,
            explicit_confirmed=False,
        )


def test_match_creates_proposal_and_requires_both_yes():
    terms = _fresh_terms()
    for role in ("worker", "employer"):
        for k in TERM_KEYS:
            t_key: TermKey = k  # type: ignore[assignment]
            record_collection_answer(
                term=terms[t_key],
                role=role,
                role_completed=False,
                status="concrete",
                value=_sample_val(t_key, 10000),
                vague_code=None,
                missing_reason=None,
                attempts=1,
                explicit_confirmed=True,
            )

    # Only worker finished -> still COLLECTING
    finalize_collection_and_compare_if_ready(terms, True, False)
    assert terms["salary"].state == TermState.COLLECTING

    # Both finished -> MATCH creates PROPOSED v1 (NOT auto-CONFIRMED!)
    finalize_collection_and_compare_if_ready(terms, True, True)
    assert terms["salary"].state == TermState.PROPOSED
    assert terms["salary"].proposal_version == 1

    # Only worker says yes -> still PROPOSED
    submit_proposal_decision(terms["salary"], "worker", 1, "yes")
    assert terms["salary"].state == TermState.PROPOSED

    # Employer says yes on v1 -> CONFIRMED
    submit_proposal_decision(terms["salary"], "employer", 1, "yes")
    assert terms["salary"].state == TermState.CONFIRMED


def test_stale_proposal_version_rejected_and_confirmed_locked():
    terms = _fresh_terms()
    record_collection_answer(terms["salary"], "worker", False, "concrete", {"amount_inr": 9000, "explicit_zero": False}, None, None, 1, True)
    record_collection_answer(terms["salary"], "employer", False, "concrete", {"amount_inr": 9000, "explicit_zero": False}, None, None, 1, True)
    finalize_collection_and_compare_if_ready(terms, True, True)

    with pytest.raises(StateTransitionError):
        submit_proposal_decision(terms["salary"], "worker", 99, "yes")

    submit_proposal_decision(terms["salary"], "worker", 1, "yes")
    submit_proposal_decision(terms["salary"], "employer", 1, "yes")
    assert terms["salary"].state == TermState.CONFIRMED

    # Cannot silently change or re-decide confirmed term
    with pytest.raises(StateTransitionError):
        submit_proposal_decision(terms["salary"], "employer", 1, "no")

    # Explicit revision creates v2 and invalidates both prior Yes decisions
    revise_proposal_version(terms["salary"], "employer", {"amount_inr": 9500, "explicit_zero": False}, True)
    assert terms["salary"].state == TermState.PROPOSED
    assert terms["salary"].proposal_version == 2
    assert terms["salary"].worker_decision is None
    assert terms["salary"].employer_decision is None


def test_rejection_allows_one_correction_per_participant_then_not_agreed():
    terms = _fresh_terms()
    record_collection_answer(terms["salary"], "worker", False, "concrete", {"amount_inr": 10000, "explicit_zero": False}, None, None, 1, True)
    record_collection_answer(terms["salary"], "employer", False, "concrete", {"amount_inr": 10000, "explicit_zero": False}, None, None, 1, True)
    finalize_collection_and_compare_if_ready(terms, True, True)

    # Worker rejects v1 -> AWAITING_CORRECTION
    submit_proposal_decision(terms["salary"], "worker", 1, "no")
    assert terms["salary"].state == TermState.AWAITING_CORRECTION

    # Worker uses their 1 correction -> creates v2, both decisions cleared
    submit_correction_proposal(terms["salary"], "worker", 1, "propose", {"amount_inr": 10500, "explicit_zero": False}, True)
    assert terms["salary"].state == TermState.PROPOSED
    assert terms["salary"].proposal_version == 2
    assert terms["salary"].worker_decision is None

    # Employer rejects v2 -> AWAITING_CORRECTION (employer still has 1 correction)
    submit_proposal_decision(terms["salary"], "employer", 2, "no")
    assert terms["salary"].state == TermState.AWAITING_CORRECTION

    # Worker tries a 2nd correction -> blocked!
    with pytest.raises(StateTransitionError):
        submit_correction_proposal(terms["salary"], "worker", 2, "propose", {"amount_inr": 10200, "explicit_zero": False}, True)

    # Employer uses their 1 correction -> v3
    submit_correction_proposal(terms["salary"], "employer", 2, "propose", {"amount_inr": 10200, "explicit_zero": False}, True)
    assert terms["salary"].proposal_version == 3

    # If rejected again after both participants used their correction -> NOT_AGREED
    submit_proposal_decision(terms["salary"], "worker", 3, "no")
    assert terms["salary"].state == TermState.NOT_AGREED


def test_clarification_requires_equivalent_concrete_proposals_else_not_agreed():
    terms = _fresh_terms()
    record_collection_answer(terms["paid_leave"], "worker", False, "concrete", {"days_per_month": 3}, None, None, 1, True)
    record_collection_answer(terms["paid_leave"], "employer", False, "concrete", {"days_per_month": 1}, None, None, 1, True)
    finalize_collection_and_compare_if_ready(terms, True, True)
    assert terms["paid_leave"].state == TermState.MISMATCH

    # Divergent clarification -> NOT_AGREED
    submit_clarification_proposal(terms["paid_leave"], "worker", "propose", {"days_per_month": 3}, True)
    assert terms["paid_leave"].state == TermState.MISMATCH
    submit_clarification_proposal(terms["paid_leave"], "employer", "propose", {"days_per_month": 1}, True)
    assert terms["paid_leave"].state == TermState.NOT_AGREED


def _sample_val(term_key: TermKey, sal: int) -> dict:
    return {
        "salary": {"amount_inr": sal, "explicit_zero": False},
        "hours": {"daily_hours": 8.0},
        "weekly_off": {"no_weekly_off": False, "days": ["sun"]},
        "paid_leave": {"days_per_month": 2},
        "duties": {"categories": ["cooking"], "other_text": None},
        "advance": {"amount_inr": 0, "repayment_method": "none", "deduction_amount_inr": None, "repayment_duration_months": None},
        "notice_period": {"days": 15, "normalized_from_months": False, "original_months": None},
    }[term_key]
