from __future__ import annotations

from backend.models import ComparisonStatus, TermAnswer
from backend.normalizer import compare_terms, normalize_term_value


def test_duty_and_weekly_off_set_normalization():
    w_off_a = normalize_term_value("weekly_off", {"no_weekly_off": False, "days": ["sun", "wed", "sun"]})
    w_off_b = normalize_term_value("weekly_off", {"no_weekly_off": False, "days": ["wed", "sun"]})
    assert w_off_a == w_off_b == {"no_weekly_off": False, "days": ["wed", "sun"]}

    duties_a = normalize_term_value("duties", {"categories": ["utensils", "cooking", "other"], "other_text": "  Dusting  "})
    duties_b = normalize_term_value("duties", {"categories": ["cooking", "other", "utensils"], "other_text": "dusting"})
    assert duties_a == duties_b


def test_duties_mismatch_when_other_text_differs():
    w = TermAnswer(status="concrete", value={"categories": ["cooking", "other"], "other_text": "dusting"})
    e = TermAnswer(status="concrete", value={"categories": ["cooking", "other"], "other_text": "ironing"})
    assert compare_terms("duties", w, e) == ComparisonStatus.MISMATCH


def test_notice_period_month_vs_30_days_matches():
    w = TermAnswer(status="concrete", value={"days": 30, "normalized_from_months": True, "original_months": 1.0})
    e = TermAnswer(status="concrete", value={"days": 30, "normalized_from_months": False, "original_months": None})
    assert compare_terms("notice_period", w, e) == ComparisonStatus.MATCH


def test_advance_comparison_requires_matching_repayment():
    same_amt_diff_method_w = TermAnswer(
        status="concrete",
        value={"amount_inr": 5000, "repayment_method": "monthly_deduction", "deduction_amount_inr": 1000, "repayment_duration_months": 5},
    )
    same_amt_diff_method_e = TermAnswer(
        status="concrete",
        value={"amount_inr": 5000, "repayment_method": "lump_sum", "deduction_amount_inr": None, "repayment_duration_months": None},
    )
    assert compare_terms("advance", same_amt_diff_method_w, same_amt_diff_method_e) == ComparisonStatus.MISMATCH

    # Unspecified repayment must NOT produce MATCH even if amounts match
    unspec_w = TermAnswer(
        status="concrete",
        value={"amount_inr": 5000, "repayment_method": "unspecified", "deduction_amount_inr": None, "repayment_duration_months": None},
    )
    unspec_e = TermAnswer(
        status="concrete",
        value={"amount_inr": 5000, "repayment_method": "unspecified", "deduction_amount_inr": None, "repayment_duration_months": None},
    )
    assert compare_terms("advance", unspec_w, unspec_e) == ComparisonStatus.VAGUE

    # Zero advance on both sides matches cleanly
    no_adv = TermAnswer(
        status="concrete",
        value={"amount_inr": 0, "repayment_method": "none", "deduction_amount_inr": None, "repayment_duration_months": None},
    )
    assert compare_terms("advance", no_adv, no_adv) == ComparisonStatus.MATCH


def test_exact_comparison_precedence_missing_before_vague_before_match_mismatch():
    missing = TermAnswer(status="missing")
    vague = TermAnswer(status="vague")
    concrete_10 = TermAnswer(status="concrete", value={"amount_inr": 10000, "explicit_zero": False})
    concrete_12 = TermAnswer(status="concrete", value={"amount_inr": 12000, "explicit_zero": False})

    # 1. Missing beats Vague and Concrete
    assert compare_terms("salary", missing, vague) == ComparisonStatus.MISSING
    assert compare_terms("salary", concrete_10, missing) == ComparisonStatus.MISSING

    # 2. Vague beats Concrete
    assert compare_terms("salary", vague, concrete_10) == ComparisonStatus.VAGUE
    assert compare_terms("salary", concrete_12, vague) == ComparisonStatus.VAGUE

    # 3. Equal Concrete -> Match
    assert compare_terms("salary", concrete_10, concrete_10) == ComparisonStatus.MATCH

    # 4. Different Concrete -> Mismatch
    assert compare_terms("salary", concrete_10, concrete_12) == ComparisonStatus.MISMATCH
