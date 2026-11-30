from __future__ import annotations

from typing import Literal

from backend.database import Database
from backend.models import Language, TermAnswer, TermKey
from backend.state_machine import finalize_collection_and_compare_if_ready


def create_demo_session(
    db: Database,
    *,
    scenario: Literal["balanced_mix", "all_match", "disagreement"],
    worker_language: Language,
    employer_language: Language,
) -> dict:
    """
    Create an explicitly labelled Demonstration Mode agreement exercising the real backend engine.
    Returns both role tokens so an evaluator can explore the full two-party flow without pretending
    sample inputs are voice recordings.
    """
    agreement, worker_token = db.create_agreement("worker", worker_language, is_demo=True)
    agreement, employer_token, err = db.join_agreement(agreement.code, "employer", employer_language)
    if agreement is None or employer_token is None or err is not None:
        raise RuntimeError("Failed to initialize demonstration agreement.")

    agreement.worker_freedom = "free"
    agreement.employer_freedom = "free"

    if scenario == "all_match":
        w_answers = _sample_match_answers()
        e_answers = _sample_match_answers()
    elif scenario == "disagreement":
        w_answers = _sample_worker_disagreement_answers()
        e_answers = _sample_employer_disagreement_answers()
    else:
        # balanced_mix demonstrates Match, Mismatch, Vague, Missing, Confirmed & Not Agreed flows
        w_answers = _sample_balanced_worker()
        e_answers = _sample_balanced_employer()

    for key, ans in w_answers.items():
        agreement.terms[key].worker_answer = ans
    for key, ans in e_answers.items():
        agreement.terms[key].employer_answer = ans

    agreement.worker_completed = True
    agreement.employer_completed = True
    finalize_collection_and_compare_if_ready(agreement.terms, True, True)
    db.save_agreement(agreement)

    return {
        "is_demo": True,
        "demo_notice": "Sample data loaded in Demonstration Mode (not real voice input). Uses the real comparison and confirmation engine.",
        "code": agreement.code,
        "scenario": scenario,
        "worker_token": worker_token,
        "employer_token": employer_token,
    }


def _sample_match_answers() -> dict[TermKey, TermAnswer]:
    return {
        "salary": TermAnswer(status="concrete", value={"amount_inr": 12000, "explicit_zero": False}, attempts=1),
        "hours": TermAnswer(status="concrete", value={"daily_hours": 8.0}, attempts=1),
        "weekly_off": TermAnswer(status="concrete", value={"no_weekly_off": False, "days": ["sun"]}, attempts=1),
        "paid_leave": TermAnswer(status="concrete", value={"days_per_month": 2}, attempts=1),
        "duties": TermAnswer(status="concrete", value={"categories": ["cooking", "utensils"], "other_text": None}, attempts=1),
        "advance": TermAnswer(
            status="concrete",
            value={"amount_inr": 0, "repayment_method": "none", "deduction_amount_inr": None, "repayment_duration_months": None},
            attempts=1,
        ),
        "notice_period": TermAnswer(status="concrete", value={"days": 30, "normalized_from_months": True, "original_months": 1.0}, attempts=1),
    }


def _sample_balanced_worker() -> dict[TermKey, TermAnswer]:
    return {
        "salary": TermAnswer(status="concrete", value={"amount_inr": 12000, "explicit_zero": False}, attempts=1),
        "hours": TermAnswer(status="concrete", value={"daily_hours": 8.0}, attempts=1),
        "weekly_off": TermAnswer(status="concrete", value={"no_weekly_off": False, "days": ["sun"]}, attempts=1),
        "paid_leave": TermAnswer(status="concrete", value={"days_per_month": 2}, attempts=1),
        "duties": TermAnswer(status="concrete", value={"categories": ["cooking", "sweeping", "mopping"], "other_text": None}, attempts=1),
        "advance": TermAnswer(status="vague", value=None, vague_code="later", attempts=1),
        "notice_period": TermAnswer(status="concrete", value={"days": 30, "normalized_from_months": True, "original_months": 1.0}, attempts=1),
    }


def _sample_balanced_employer() -> dict[TermKey, TermAnswer]:
    return {
        "salary": TermAnswer(status="concrete", value={"amount_inr": 10000, "explicit_zero": False}, attempts=1),
        "hours": TermAnswer(status="concrete", value={"daily_hours": 8.0}, attempts=1),
        "weekly_off": TermAnswer(status="concrete", value={"no_weekly_off": False, "days": ["sun"]}, attempts=1),
        "paid_leave": TermAnswer(status="concrete", value={"days_per_month": 1}, attempts=1),
        "duties": TermAnswer(status="concrete", value={"categories": ["cooking", "sweeping", "mopping", "utensils"], "other_text": None}, attempts=1),
        "advance": TermAnswer(
            status="concrete",
            value={"amount_inr": 5000, "repayment_method": "monthly_deduction", "deduction_amount_inr": 1000, "repayment_duration_months": 5},
            attempts=1,
        ),
        "notice_period": TermAnswer(status="missing", value=None, missing_reason="skipped", attempts=3),
    }


def _sample_worker_disagreement_answers() -> dict[TermKey, TermAnswer]:
    return {
        "salary": TermAnswer(status="concrete", value={"amount_inr": 15000, "explicit_zero": False}, attempts=1),
        "hours": TermAnswer(status="concrete", value={"daily_hours": 6.0}, attempts=1),
        "weekly_off": TermAnswer(status="concrete", value={"no_weekly_off": False, "days": ["sun", "wed"]}, attempts=1),
        "paid_leave": TermAnswer(status="concrete", value={"days_per_month": 3}, attempts=1),
        "duties": TermAnswer(status="concrete", value={"categories": ["cooking"], "other_text": None}, attempts=1),
        "advance": TermAnswer(
            status="concrete",
            value={"amount_inr": 6000, "repayment_method": "monthly_deduction", "deduction_amount_inr": 1000, "repayment_duration_months": 6},
            attempts=1,
        ),
        "notice_period": TermAnswer(status="concrete", value={"days": 15, "normalized_from_months": False, "original_months": None}, attempts=1),
    }


def _sample_employer_disagreement_answers() -> dict[TermKey, TermAnswer]:
    return {
        "salary": TermAnswer(status="concrete", value={"amount_inr": 11000, "explicit_zero": False}, attempts=1),
        "hours": TermAnswer(status="concrete", value={"daily_hours": 9.0}, attempts=1),
        "weekly_off": TermAnswer(status="concrete", value={"no_weekly_off": False, "days": ["sun"]}, attempts=1),
        "paid_leave": TermAnswer(status="concrete", value={"days_per_month": 1}, attempts=1),
        "duties": TermAnswer(status="concrete", value={"categories": ["cooking", "utensils", "laundry"], "other_text": None}, attempts=1),
        "advance": TermAnswer(
            status="concrete",
            value={"amount_inr": 6000, "repayment_method": "lump_sum", "deduction_amount_inr": None, "repayment_duration_months": None},
            attempts=1,
        ),
        "notice_period": TermAnswer(status="concrete", value={"days": 30, "normalized_from_months": False, "original_months": None}, attempts=1),
    }
