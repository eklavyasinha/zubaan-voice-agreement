from __future__ import annotations

import re
from typing import Any

from backend.models import (
    AdvanceValue,
    ComparisonStatus,
    DUTY_ORDER,
    DutiesValue,
    HoursValue,
    Language,
    NoticePeriodValue,
    PaidLeaveValue,
    SalaryValue,
    TermAnswer,
    TermKey,
    WEEKDAY_ORDER,
    WeeklyOffValue,
)

_WEEKDAY_LABELS: dict[str, dict[Language, str]] = {
    "mon": {"en": "Monday", "hi": "सोमवार"},
    "tue": {"en": "Tuesday", "hi": "मंगलवार"},
    "wed": {"en": "Wednesday", "hi": "बुधवार"},
    "thu": {"en": "Thursday", "hi": "गुरुवार"},
    "fri": {"en": "Friday", "hi": "शुक्रवार"},
    "sat": {"en": "Saturday", "hi": "शनिवार"},
    "sun": {"en": "Sunday", "hi": "रविवार"},
}

_DUTY_LABELS: dict[str, dict[Language, str]] = {
    "cooking": {"en": "Cooking", "hi": "खाना बनाना"},
    "sweeping": {"en": "Sweeping", "hi": "झाड़ू"},
    "mopping": {"en": "Mopping", "hi": "पोंछा"},
    "utensils": {"en": "Utensils", "hi": "बर्तन"},
    "laundry": {"en": "Laundry", "hi": "कपड़े धोना"},
    "other": {"en": "Other", "hi": "अन्य"},
}

_REPAYMENT_LABELS: dict[str, dict[Language, str]] = {
    "none": {"en": "No advance", "hi": "कोई एडवांस नहीं"},
    "monthly_deduction": {"en": "Monthly deduction", "hi": "मासिक कटौती"},
    "lump_sum": {"en": "Lump sum", "hi": "एकमुश्त वापसी"},
    "unspecified": {"en": "Repayment method unspecified", "hi": "वापसी का तरीका तय नहीं"},
}


def _normalize_other_text(text: str | None) -> str | None:
    if text is None:
        return None
    cleaned = re.sub(r"\s+", " ", text.strip().lower())
    return cleaned or None


def normalize_term_value(term_key: TermKey, raw_value: dict[str, Any]) -> dict[str, Any]:
    """Validate and canonically normalize a term value using Pydantic schemas."""
    if term_key == "salary":
        parsed = SalaryValue.model_validate(raw_value)
        return {"amount_inr": parsed.amount_inr, "explicit_zero": parsed.explicit_zero}

    if term_key == "hours":
        parsed = HoursValue.model_validate(raw_value)
        hrs = round(float(parsed.daily_hours), 2)
        return {"daily_hours": hrs}

    if term_key == "weekly_off":
        parsed = WeeklyOffValue.model_validate(raw_value)
        if parsed.no_weekly_off:
            return {"no_weekly_off": True, "days": []}
        unique_days = set(parsed.days)
        ordered = [d for d in WEEKDAY_ORDER if d in unique_days]
        return {"no_weekly_off": False, "days": ordered}

    if term_key == "paid_leave":
        parsed = PaidLeaveValue.model_validate(raw_value)
        return {"days_per_month": parsed.days_per_month}

    if term_key == "duties":
        parsed = DutiesValue.model_validate(raw_value)
        unique_cats = set(parsed.categories)
        ordered = [c for c in DUTY_ORDER if c in unique_cats]
        other_norm = _normalize_other_text(parsed.other_text) if "other" in ordered else None
        return {"categories": ordered, "other_text": other_norm}

    if term_key == "advance":
        parsed = AdvanceValue.model_validate(raw_value)
        if parsed.amount_inr == 0:
            return {
                "amount_inr": 0,
                "repayment_method": "none",
                "deduction_amount_inr": None,
                "repayment_duration_months": None,
            }
        return {
            "amount_inr": parsed.amount_inr,
            "repayment_method": parsed.repayment_method,
            "deduction_amount_inr": parsed.deduction_amount_inr,
            "repayment_duration_months": parsed.repayment_duration_months,
        }

    if term_key == "notice_period":
        parsed = NoticePeriodValue.model_validate(raw_value)
        return {
            "days": parsed.days,
            "normalized_from_months": parsed.normalized_from_months,
            "original_months": parsed.original_months,
        }

    raise ValueError(f"Unsupported term key: {term_key}")


def _canonical_comparable_payload(term_key: TermKey, norm_value: dict[str, Any]) -> Any:
    """Extract canonical equality structure (ignores metadata like original_months when normalized days match)."""
    if term_key == "salary":
        return norm_value["amount_inr"]
    if term_key == "hours":
        return round(float(norm_value["daily_hours"]), 2)
    if term_key == "weekly_off":
        return (bool(norm_value["no_weekly_off"]), tuple(norm_value["days"]))
    if term_key == "paid_leave":
        return int(norm_value["days_per_month"])
    if term_key == "duties":
        return (tuple(norm_value["categories"]), _normalize_other_text(norm_value.get("other_text")))
    if term_key == "advance":
        return (
            int(norm_value["amount_inr"]),
            norm_value["repayment_method"],
            norm_value.get("deduction_amount_inr"),
            norm_value.get("repayment_duration_months"),
        )
    if term_key == "notice_period":
        return int(norm_value["days"])
    raise ValueError(f"Unsupported term key: {term_key}")


def are_concrete_values_equal(term_key: TermKey, val_a: dict[str, Any], val_b: dict[str, Any]) -> bool:
    norm_a = normalize_term_value(term_key, val_a)
    norm_b = normalize_term_value(term_key, val_b)
    if term_key == "advance":
        # Unspecified repayment is never considered an equal concrete agreement
        if (norm_a["amount_inr"] > 0 and norm_a["repayment_method"] == "unspecified") or (
            norm_b["amount_inr"] > 0 and norm_b["repayment_method"] == "unspecified"
        ):
            return False
    return _canonical_comparable_payload(term_key, norm_a) == _canonical_comparable_payload(term_key, norm_b)


def compare_terms(
    term_key: TermKey,
    worker_answer: TermAnswer | None,
    employer_answer: TermAnswer | None,
) -> ComparisonStatus:
    """Deterministic comparison adhering strictly to Section 12 precedence."""
    # Precedence 1: If either participant's term is Missing or unresolved -> MISSING
    if worker_answer is None or employer_answer is None:
        return ComparisonStatus.MISSING
    if worker_answer.status == "missing" or employer_answer.status == "missing":
        return ComparisonStatus.MISSING

    # Precedence 2: If either participant's term is Vague -> VAGUE
    if worker_answer.status == "vague" or employer_answer.status == "vague":
        return ComparisonStatus.VAGUE

    if worker_answer.value is None or employer_answer.value is None:
        return ComparisonStatus.MISSING

    norm_w = normalize_term_value(term_key, worker_answer.value)
    norm_e = normalize_term_value(term_key, employer_answer.value)

    # Special advance integrity rule:
    # Do not consider an advance amount alone sufficient if repayment terms differ or are unresolved.
    if term_key == "advance":
        w_unspec = norm_w["amount_inr"] > 0 and norm_w["repayment_method"] == "unspecified"
        e_unspec = norm_e["amount_inr"] > 0 and norm_e["repayment_method"] == "unspecified"
        if w_unspec or e_unspec:
            if norm_w["amount_inr"] != norm_e["amount_inr"]:
                return ComparisonStatus.MISMATCH
            return ComparisonStatus.VAGUE

    # Precedence 3: Concrete normalized values equal -> MATCH
    if _canonical_comparable_payload(term_key, norm_w) == _canonical_comparable_payload(term_key, norm_e):
        return ComparisonStatus.MATCH

    # Precedence 4: Otherwise -> MISMATCH
    return ComparisonStatus.MISMATCH


def format_indian_number(n: int) -> str:
    s = str(abs(n))
    if len(s) <= 3:
        res = s
    else:
        last3 = s[-3:]
        rest = s[:-3]
        groups = []
        while len(rest) > 2:
            groups.append(rest[-2:])
            rest = rest[:-2]
        if rest:
            groups.append(rest)
        res = ",".join(reversed(groups)) + "," + last3
    return f"-{res}" if n < 0 else res


def spell_digits(num_str: str, lang: Language) -> str:
    digit_words_en = {
        "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four",
        "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine",
        ".": "point",
    }
    digit_words_hi = {
        "0": "शून्य", "1": "एक", "2": "दो", "3": "तीन", "4": "चार",
        "5": "पाँच", "6": "छह", "7": "सात", "8": "आठ", "9": "नौ",
        ".": "दशमलव",
    }
    mapping = digit_words_hi if lang == "hi" else digit_words_en
    return ", ".join(mapping.get(ch, ch) for ch in num_str if ch in mapping)


def format_term_display(term_key: TermKey, value: dict[str, Any] | None, lang: Language) -> str:
    if value is None:
        return "अनुपलब्ध / स्पष्ट नहीं" if lang == "hi" else "Missing"

    norm = normalize_term_value(term_key, value)
    if term_key == "salary":
        amt = format_indian_number(norm["amount_inr"])
        return f"₹{amt} प्रति माह" if lang == "hi" else f"₹{amt} / month"

    if term_key == "hours":
        hrs = norm["daily_hours"]
        hrs_str = f"{int(hrs)}" if float(hrs).is_integer() else f"{hrs:g}"
        return f"{hrs_str} घंटे प्रति दिन" if lang == "hi" else f"{hrs_str} hours / day"

    if term_key == "weekly_off":
        if norm["no_weekly_off"]:
            return "कोई साप्ताहिक छुट्टी नहीं" if lang == "hi" else "No weekly off"
        names = [_WEEKDAY_LABELS[d][lang] for d in norm["days"]]
        return ", ".join(names)

    if term_key == "paid_leave":
        d = norm["days_per_month"]
        return f"{d} दिन प्रति माह" if lang == "hi" else f"{d} day(s) / month"

    if term_key == "duties":
        labels = []
        for cat in norm["categories"]:
            if cat == "other" and norm.get("other_text"):
                prefix = _DUTY_LABELS["other"][lang]
                labels.append(f"{prefix}: {norm['other_text']}")
            else:
                labels.append(_DUTY_LABELS[cat][lang])
        return ", ".join(labels)

    if term_key == "advance":
        amt = norm["amount_inr"]
        if amt == 0:
            return "कोई एडवांस नहीं (₹0)" if lang == "hi" else "No advance (₹0)"
        method_lbl = _REPAYMENT_LABELS[norm["repayment_method"]][lang]
        parts = [f"₹{format_indian_number(amt)} ({method_lbl})"]
        if norm.get("deduction_amount_inr") is not None:
            ded = format_indian_number(norm["deduction_amount_inr"])
            parts.append(f"₹{ded}/माह कटौती" if lang == "hi" else f"₹{ded}/month deduction")
        if norm.get("repayment_duration_months") is not None:
            dur = norm["repayment_duration_months"]
            parts.append(f"{dur} महीने" if lang == "hi" else f"{dur} month(s)")
        return ", ".join(parts)

    if term_key == "notice_period":
        days = norm["days"]
        base = f"{days} दिन" if lang == "hi" else f"{days} day(s)"
        if norm.get("normalized_from_months") and norm.get("original_months") is not None:
            orig = f"{norm['original_months']:g}"
            note = f" ({orig} महीने से 30 दिन/माह नियम)" if lang == "hi" else f" (from {orig} month(s) via 30-day rule)"
            return base + note
        return base

    return str(norm)


def format_readback(
    term_key: TermKey,
    value: dict[str, Any],
    lang: Language,
    digit_by_digit: bool = False,
) -> str:
    display = format_term_display(term_key, value, lang)
    norm = normalize_term_value(term_key, value)
    if not digit_by_digit:
        if lang == "hi":
            return f"मैंने समझा: {display}। क्या यह सही है?"
        return f"I understood: {display}. Is that right?"

    # Digit-by-digit confirmation readback for rejected attempts
    digits_part = ""
    if term_key == "salary":
        digits_part = spell_digits(str(norm["amount_inr"]), lang)
    elif term_key == "hours":
        digits_part = spell_digits(f"{norm['daily_hours']:g}", lang)
    elif term_key == "paid_leave":
        digits_part = spell_digits(str(norm["days_per_month"]), lang)
    elif term_key == "advance":
        digits_part = spell_digits(str(norm["amount_inr"]), lang)
    elif term_key == "notice_period":
        digits_part = spell_digits(str(norm["days"]), lang)

    if digits_part:
        if lang == "hi":
            return f"कृपया ध्यान से सुनें — अंकों में: {digits_part} ({display})। क्या यह सही है?"
        return f"Please check digit by digit: {digits_part} ({display}). Is that right?"

    if lang == "hi":
        return f"मैं फिर से दोहरा रहा हूँ: {display}। क्या यह सही है?"
    return f"Let me repeat carefully: {display}. Is that right?"
