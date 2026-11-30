from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from backend.models import DUTY_ORDER, Language, TermKey, WEEKDAY_ORDER
from backend.normalizer import format_readback, format_term_display, normalize_term_value

_DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")

_UNITS_AND_TENS: dict[str, float] = {
    # English
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
    "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
    "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
    "half": 0.5,
    # Hindi Devanagari
    "शून्य": 0, "जीरो": 0, "सिफर": 0,
    "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पांच": 5, "पाँच": 5,
    "छह": 6, "छः": 6, "छे": 6, "सात": 7, "आठ": 8, "नौ": 9, "दस": 10,
    "ग्यारह": 11, "बारह": 12, "तेरह": 13, "चौदह": 14, "पंद्रह": 15, "पन्द्रह": 15,
    "सोलह": 16, "सत्रह": 17, "अठारह": 18, "उन्नीस": 19, "बीस": 20,
    "इक्कीस": 21, "बाईस": 22, "बाइस": 22, "तेईस": 23, "चौबीस": 24,
    "पच्चीस": 25, "छब्बीस": 26, "सत्ताईस": 27, "अट्ठाईस": 28, "उनतीस": 29,
    "तीस": 30, "इकतीस": 31, "पैंतीस": 35, "चालीस": 40, "पैंतालीस": 45,
    "पचास": 50, "साठ": 60, "सत्तर": 70, "अस्सी": 80, "नब्बे": 90,
    "आधा": 0.5, "आधे": 0.5, "आधी": 0.5,
    # Common Hindi Romanized
    "shunya": 0, "ek": 1, "do": 2, "teen": 3, "char": 4, "chaar": 4,
    "paanch": 5, "panch": 5, "chhe": 6, "cheh": 6, "saat": 7, "sat": 7,
    "aath": 8, "nau": 9, "das": 10, "gyarah": 11, "barah": 12,
    "terah": 13, "chaudah": 14, "pandrah": 15, "solah": 16, "satrah": 17,
    "atharah": 18, "unnis": 19, "bees": 20, "ikkees": 21, "baees": 22,
    "tees": 30, "chalis": 40, "pachas": 50, "saath": 60, "sattar": 70,
    "assi": 80, "nabbe": 90,
    "aadha": 0.5, "adha": 0.5,
}

_MULTIPLIERS: dict[str, int] = {
    "hundred": 100, "सौ": 100, "sau": 100,
    "thousand": 1000, "हज़ार": 1000, "हजार": 1000, "hazar": 1000, "hazaar": 1000,
    "lakh": 100000, "lac": 100000, "lakhs": 100000, "लाख": 100000,
}

_COLLOQUIAL_STANDALONE: dict[str, float] = {
    "डेढ़": 1.5, "डेढ": 1.5, "dedh": 1.5,
    "ढाई": 2.5, "अढ़ाई": 2.5, "dhai": 2.5, "adhai": 2.5,
}

_SAADHE_WORDS = {"साढ़े", "साढे", "saadhe", "sadhe"}
_SAWA_WORDS = {"सवा", "sawa"}
_PAUNE_WORDS = {"पौने", "paune"}

_VAGUE_PATTERNS = [
    r"\blater\b", r"\bas needed\b", r"\bwhenever\b", r"\bwhatever\b", r"\bsuitable\b",
    r"\bwe['’]?ll decide\b", r"\bwill decide\b", r"\bdecide later\b", r"\bsometimes\b",
    r"\bdepends\b", r"\bflexible\b", r"\bnot sure\b", r"\bunsure\b", r"\bdon['’]?t know\b",
    r"\bunknown\b", r"\bmaybe\b", r"\bapprox(?:imately)?\b", r"\bcan['’]?t say\b",
    r"\bsee later\b", r"\btalk later\b",
    r"बाद\s*में", r"तय\s*करेंगे", r"देख\s*लेंगे", r"जैसा\s*ठीक\s*लगे",
    r"ज़रूरत\s*के\s*हिसाब", r"जरूरत\s*के\s*हिसाब", r"कभी[\s-]*कभी",
    r"पता\s*नहीं", r"मालूम\s*नहीं", r"कुछ\s*कह\s*नहीं", r"निश्चित\s*नहीं",
    r"baad\s*mein", r"baad\s*me", r"tay\s*karenge", r"dekh\s*lenge",
    r"jaisa\s*theek", r"pata\s*nahi", r"maloom\s*nahi", r"kabhi\s*kabhi",
]

_OFF_TOPIC_KEYWORDS = [
    "weather", "cricket", "movie", "song", "train", "bus", "hospital", "politics",
    "election", "football", "recipe", "joke", "hello", "how are you", "what is your name",
    "मौसम", "क्रिकेट", "फिल्म", "गाना", "ट्रेन", "बस", "चुटकुला", "नमस्ते", "कैसे हो",
]

_WEEKDAY_ALIASES: dict[str, str] = {
    "mon": "mon", "monday": "mon", "सोमवार": "mon", "somvar": "mon", "somwar": "mon",
    "tue": "tue", "tues": "tue", "tuesday": "tue", "मंगलवार": "tue", "mangalvar": "tue", "mangalwar": "tue",
    "wed": "wed", "wednesday": "wed", "बुधवार": "wed", "budhvar": "wed", "budhwar": "wed",
    "thu": "thu", "thur": "thu", "thurs": "thu", "thursday": "thu",
    "गुरुवार": "thu", "वीरवार": "thu", "बृहस्पतिवार": "thu", "guruvar": "thu", "guruwar": "thu", "brihaspativar": "thu",
    "fri": "fri", "friday": "fri", "शुक्रवार": "fri", "shukravar": "fri", "shukrawar": "fri",
    "sat": "sat", "saturday": "sat", "शनिवार": "sat", "shanivar": "sat", "shaniwar": "sat",
    "sun": "sun", "sunday": "sun", "रविवार": "sun", "इतवार": "sun", "ravivar": "sun", "raviwar": "sun", "itvaar": "sun", "itwar": "sun",
}

_DUTY_KEYWORDS: dict[str, list[str]] = {
    "cooking": ["cook", "cooking", "khana", "roti", "sabzi", "meal", "meals", "breakfast", "dinner", "lunch", "खाना", "रसोई", "रोटी", "सब्जी", "पकाना"],
    "sweeping": ["sweep", "sweeping", "broom", "jhadu", "झाड़ू", "झाडू"],
    "mopping": ["mop", "mopping", "pocha", "pochha", "पोंछा", "पोछा"],
    "utensils": ["utensil", "utensils", "dish", "dishes", "bartan", "बर्तन", "कप प्लेट"],
    "laundry": ["laundry", "clothes", "washing clothes", "kapde", "कपड़े", "कपडे", "धुलाई"],
}

_OTHER_DUTY_KEYWORDS: dict[str, str] = {
    "dusting": "dusting", "डस्टिंग": "dusting", "धूल": "dusting",
    "ironing": "ironing", "press": "ironing", "istri": "ironing", "इस्त्री": "ironing", "प्रेस": "ironing",
    "childcare": "childcare", "baby": "childcare", "babysit": "childcare", "बच्चे": "childcare", "बच्चों": "childcare",
    "elder care": "elder care", "elderly": "elder care", "बुजुर्ग": "elder care",
    "groceries": "groceries", "shopping": "groceries", "sabzi lana": "groceries", "बाज़ार": "groceries", "राशन": "groceries",
    "gardening": "gardening", "plants": "gardening", "बगीचा": "gardening",
    "pet care": "pet care", "dog": "pet care",
}


@dataclass
class ParseOutcome:
    classification: str  # concrete | vague | uncertain | off_topic
    value: dict[str, Any] | None = None
    requires_explicit_zero_confirm: bool = False
    normalization_note_en: str | None = None
    normalization_note_hi: str | None = None
    error: str | None = None


def normalize_digits_text(text: str) -> str:
    cleaned = text.translate(_DEVANAGARI_DIGITS)
    # Remove Indian/Western commas inside numbers like 1,00,000 or 12,500
    cleaned = re.sub(r"(?<=\d),(?=\d)", "", cleaned)
    # Separate currency symbols from adjacent digits so ₹12500 tokenizes cleanly
    cleaned = re.sub(r"[₹$]", " ", cleaned)
    cleaned = re.sub(r"\brs\.?(?=\d)", "rs ", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def _is_vague(text: str) -> bool:
    lowered = text.lower()
    return any(re.search(pat, lowered) for pat in _VAGUE_PATTERNS)


def _has_range_conflict(text: str) -> bool:
    lowered = normalize_digits_text(text).lower()
    range_patterns = [
        r"\b\d+(?:\.\d+)?\s*(?:-|–|to|or|ya|से|या)\s*\d+(?:\.\d+)?\b",
        r"\bbetween\s+\d+\s+and\s+\d+\b",
    ]
    return any(re.search(pat, lowered) for pat in range_patterns)


def extract_numbers(text: str) -> list[float]:
    """Extract numeric quantities from mixed English/Hindi text safely without inventing values."""
    normalized = normalize_digits_text(text).lower()
    # Handle "one and a half" / "two and a half" before tokenization
    normalized = re.sub(r"\bone\s+and\s+(?:a\s+)?half\b", " 1.5 ", normalized)
    normalized = re.sub(r"\btwo\s+and\s+(?:a\s+)?half\b", " 2.5 ", normalized)
    normalized = re.sub(r"\band\s+(?:a\s+)?half\b", " .5 ", normalized)

    # Shorthand like 6k, 8.5k, 1.5lakh
    tokens = re.findall(r"\d+(?:\.\d+)?k\b|\d+(?:\.\d+)?|[^\s,।?!;:/]+", normalized)

    results: list[float] = []
    i = 0
    while i < len(tokens):
        tok = tokens[i]

        # Shorthand 6k / 8.5k
        m_k = re.fullmatch(r"(\d+(?:\.\d+)?)k", tok)
        if m_k:
            results.append(float(m_k.group(1)) * 1000)
            i += 1
            continue

        # Parse a contiguous number phrase starting at i
        val, next_i = _consume_number_phrase(tokens, i)
        if val is not None:
            results.append(val)
            i = next_i
            continue

        i += 1

    return results


def _consume_number_phrase(tokens: list[str], start: int) -> tuple[float | None, int]:
    i = start
    total = 0.0
    current = 0.0
    matched = False

    while i < len(tokens):
        tok = tokens[i]

        # ".5" from "and a half"
        if tok == ".5" and matched:
            current += 0.5
            i += 1
            continue

        # Colloquial prefix: saadhe / sawa / paune
        if tok in _SAADHE_WORDS or tok in _SAWA_WORDS or tok in _PAUNE_WORDS:
            if i + 1 < len(tokens):
                nxt_val = _single_numeric_token(tokens[i + 1])
                if nxt_val is not None:
                    delta = 0.5 if tok in _SAADHE_WORDS else (0.25 if tok in _SAWA_WORDS else -0.25)
                    current += nxt_val + delta
                    matched = True
                    i += 2
                    continue
            break

        # Standalone dedh / dhai
        if tok in _COLLOQUIAL_STANDALONE:
            current += _COLLOQUIAL_STANDALONE[tok]
            matched = True
            i += 1
            continue

        # Multiplier: sau / hazaar / lakh
        if tok in _MULTIPLIERS:
            mult = _MULTIPLIERS[tok]
            if not matched:
                # e.g. "सौ रुपये" -> 100
                current = 1.0
                matched = True
            if mult == 100:
                current = (current or 1.0) * 100
            else:
                total += (current or 1.0) * mult
                current = 0.0
            i += 1
            continue

        # Plain digit or unit/tens word
        single = _single_numeric_token(tok)
        if single is not None:
            if not matched:
                current = single
                matched = True
                i += 1
                continue
            # After a large multiplier (total > 0 and current == 0), e.g., "two thousand five hundred" or "एक हज़ार पाँच सौ"
            if current == 0 and total > 0:
                current = single
                i += 1
                continue
            # After hundreds (e.g., "five hundred fifty" / "पाँच सौ पचास")
            if current >= 100 and current % 100 == 0 and single < 100:
                current += single
                i += 1
                continue
            # Compound tens + unit (e.g., "twenty five" -> 25)
            if 20 <= current < 100 and (current % 10 == 0) and 0 < single < 10:
                current += single
                i += 1
                continue
            # Next independent number started
            break

        # Connector words inside numbers ("and", "रुपये") break phrase unless "and" before multiplier/tens
        if tok == "and" and matched and i + 1 < len(tokens) and (
            _single_numeric_token(tokens[i + 1]) is not None or tokens[i + 1] in _MULTIPLIERS
        ):
            i += 1
            continue

        break

    if not matched:
        return None, start
    return total + current, i


def _single_numeric_token(tok: str) -> float | None:
    if re.fullmatch(r"\d+(?:\.\d+)?", tok):
        return float(tok)
    if tok in _UNITS_AND_TENS:
        return float(_UNITS_AND_TENS[tok])
    return None


def _is_off_topic(text: str) -> bool:
    lowered = text.lower().strip()
    if len(lowered) < 2:
        return True
    return any(kw in lowered for kw in _OFF_TOPIC_KEYWORDS)


def parse_term_deterministic(term_key: TermKey, utterance: str) -> ParseOutcome:
    """Deterministically parse a spoken or typed utterance for one specific term."""
    raw = utterance.strip()
    if not raw:
        return ParseOutcome(classification="uncertain", error="Empty input")

    if _is_vague(raw):
        return ParseOutcome(classification="vague")

    if term_key == "salary":
        return _parse_salary(raw)
    if term_key == "hours":
        return _parse_hours(raw)
    if term_key == "weekly_off":
        return _parse_weekly_off(raw)
    if term_key == "paid_leave":
        return _parse_paid_leave(raw)
    if term_key == "duties":
        return _parse_duties(raw)
    if term_key == "advance":
        return _parse_advance(raw)
    if term_key == "notice_period":
        return _parse_notice_period(raw)

    return ParseOutcome(classification="uncertain", error="Unsupported term")


def _parse_salary(raw: str) -> ParseOutcome:
    if _has_range_conflict(raw):
        return ParseOutcome(classification="uncertain", error="Multiple or range salary values stated.")
    lowered = normalize_digits_text(raw).lower()
    explicit_zero = any(
        marker in lowered
        for marker in ("0", "zero", "shunya", "शून्य", "जीरो", "no salary", "koi vetan nahi", "कोई वेतन नहीं", "बिना वेतन")
    )
    nums = extract_numbers(raw)
    if not nums:
        if explicit_zero:
            return ParseOutcome(
                classification="concrete",
                value={"amount_inr": 0, "explicit_zero": True},
                requires_explicit_zero_confirm=True,
            )
        if _is_off_topic(raw):
            return ParseOutcome(classification="off_topic", error="Off-topic response for salary.")
        return ParseOutcome(classification="uncertain", error="Could not identify monthly salary amount.")

    if len(set(nums)) > 1:
        return ParseOutcome(classification="uncertain", error="Multiple numbers detected for salary.")

    amount = nums[0]
    if not amount.is_integer() or amount < 0 or amount > 1_000_000:
        return ParseOutcome(classification="uncertain", error="Salary must be a whole INR amount between 0 and 10,00,000.")

    amt_int = int(amount)
    if amt_int == 0 and not explicit_zero:
        return ParseOutcome(classification="uncertain", error="Zero salary requires explicit statement.")

    return ParseOutcome(
        classification="concrete",
        value={"amount_inr": amt_int, "explicit_zero": amt_int == 0},
        requires_explicit_zero_confirm=(amt_int == 0),
    )


def _parse_hours(raw: str) -> ParseOutcome:
    if _has_range_conflict(raw):
        return ParseOutcome(classification="uncertain", error="Range of hours detected; please state one exact number.")

    normalized = normalize_digits_text(raw).lower()
    # Handle "X hours Y minutes" / "X ghante Y minute"
    hm = re.search(
        r"(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|ghante|ghanta|घंटे|घंटा)\s*(?:and|aur|और)?\s*(\d+)\s*(?:minutes?|mins?|मिनट)",
        normalized,
    )
    if hm:
        hrs = float(hm.group(1)) + float(hm.group(2)) / 60.0
        hrs = round(hrs * 2) / 2 if abs(hrs * 2 - round(hrs * 2)) < 0.05 else round(hrs, 2)
        if 0.5 <= hrs <= 24.0:
            return ParseOutcome(classification="concrete", value={"daily_hours": hrs})
        return ParseOutcome(classification="uncertain", error="Hours must be between 0.5 and 24.")

    nums = extract_numbers(raw)
    if not nums:
        if _is_off_topic(raw):
            return ParseOutcome(classification="off_topic", error="Off-topic response for working hours.")
        return ParseOutcome(classification="uncertain", error="Could not detect working hours.")

    if len(set(nums)) > 1:
        return ParseOutcome(classification="uncertain", error="Multiple numbers detected for working hours.")

    hrs = round(float(nums[0]), 2)
    if hrs < 0.5 or hrs > 24.0:
        return ParseOutcome(classification="uncertain", error="Daily working hours must be between 0.5 and 24.")
    return ParseOutcome(classification="concrete", value={"daily_hours": hrs})


def _parse_weekly_off(raw: str) -> ParseOutcome:
    lowered = normalize_digits_text(raw).lower()
    no_off_markers = [
        "no weekly off", "no off", "no holiday", "no leave", "all 7 days", "seven days",
        "कोई छुट्टी नहीं", "कोई साप्ताहिक छुट्टी नहीं", "छुट्टी नहीं", "सातों दिन",
        "koi chhutti nahi", "koi chutti nahi", "chhutti nahi", "chutti nahi", "no chhutti",
    ]
    if any(m in lowered for m in no_off_markers):
        return ParseOutcome(classification="concrete", value={"no_weekly_off": True, "days": []})

    found_days: set[str] = set()
    # Check multi-character aliases carefully by token/word matching
    tokens = re.findall(r"[a-z]+|[\u0900-\u097f]+", lowered)
    for tok in tokens:
        if tok in _WEEKDAY_ALIASES:
            found_days.add(_WEEKDAY_ALIASES[tok])

    if found_days:
        ordered = [d for d in WEEKDAY_ORDER if d in found_days]
        return ParseOutcome(classification="concrete", value={"no_weekly_off": False, "days": ordered})

    if _is_off_topic(raw):
        return ParseOutcome(classification="off_topic", error="Off-topic response for weekly off.")
    return ParseOutcome(classification="uncertain", error="Please name the weekly off day(s) or say no weekly off.")


def _parse_paid_leave(raw: str) -> ParseOutcome:
    if _has_range_conflict(raw):
        return ParseOutcome(classification="uncertain", error="Range detected for paid leave; please give one number.")

    lowered = normalize_digits_text(raw).lower()
    no_leave_markers = [
        "no paid leave", "no leave", "zero", "shunya", "शून्य", "जीरो",
        "कोई पेड छुट्टी नहीं", "कोई छुट्टी नहीं", "छुट्टी नहीं", "koi chhutti nahi", "chutti nahi",
    ]
    nums = extract_numbers(raw)
    if not nums:
        if any(m in lowered for m in no_leave_markers):
            return ParseOutcome(classification="concrete", value={"days_per_month": 0})
        if _is_off_topic(raw):
            return ParseOutcome(classification="off_topic", error="Off-topic response for paid leave.")
        return ParseOutcome(classification="uncertain", error="Could not detect paid leave days per month.")

    if len(set(nums)) > 1:
        return ParseOutcome(classification="uncertain", error="Multiple numbers detected for paid leave.")

    days = nums[0]
    if not days.is_integer() or days < 0 or days > 31:
        return ParseOutcome(classification="uncertain", error="Paid leave must be an integer between 0 and 31 days per month.")
    return ParseOutcome(classification="concrete", value={"days_per_month": int(days)})


def _parse_duties(raw: str) -> ParseOutcome:
    lowered = normalize_digits_text(raw).lower()
    found: list[str] = []
    for cat in ("cooking", "sweeping", "mopping", "utensils", "laundry"):
        for kw in _DUTY_KEYWORDS[cat]:
            if re.search(rf"(?<!\w){re.escape(kw)}(?!\w)", lowered) if kw.isascii() else (kw in lowered):
                found.append(cat)
                break

    other_items: list[str] = []
    for kw, canonical_other in _OTHER_DUTY_KEYWORDS.items():
        hit = re.search(rf"(?<!\w){re.escape(kw)}(?!\w)", lowered) if kw.isascii() else (kw in lowered)
        if hit and canonical_other not in other_items:
            other_items.append(canonical_other)

    # Explicit "other: <text>" syntax
    m_other = re.search(r"(?:other|अन्य)\s*[:\-]\s*(.+)$", raw, flags=re.IGNORECASE)
    if m_other:
        extra = m_other.group(1).strip()
        if extra and extra.lower() not in other_items:
            other_items.append(extra)

    if other_items:
        found.append("other")

    ordered = [d for d in DUTY_ORDER if d in set(found)]
    if ordered:
        return ParseOutcome(
            classification="concrete",
            value={
                "categories": ordered,
                "other_text": ", ".join(other_items) if other_items else None,
            },
        )

    if _is_off_topic(raw):
        return ParseOutcome(classification="off_topic", error="Off-topic response for duties.")
    return ParseOutcome(classification="uncertain", error="Could not identify household duties.")


def _parse_advance(raw: str) -> ParseOutcome:
    lowered = normalize_digits_text(raw).lower()
    no_advance_markers = [
        "no advance", "none", "zero advance", "no loan", "not needed",
        "कोई एडवांस नहीं", "एडवांस नहीं", "नहीं चाहिए", "कोई पेशगी नहीं",
        "koi advance nahi", "advance nahi", "nahi chahiye",
    ]
    if any(m in lowered for m in no_advance_markers):
        return ParseOutcome(
            classification="concrete",
            value={
                "amount_inr": 0,
                "repayment_method": "none",
                "deduction_amount_inr": None,
                "repayment_duration_months": None,
            },
        )

    # Check explicit repayment method markers
    method = "unspecified"
    if any(m in lowered for m in ("monthly", "deduct", "deduction", "per month", "har mahine", "मासिक", "कटौती", "हर महीने", "महीने काटे")):
        method = "monthly_deduction"
    elif any(m in lowered for m in ("lump sum", "lumpsum", "one time", "once", "ek saath", "एकमुश्त", "एक साथ", "पूरा वापस")):
        method = "lump_sum"

    if _has_range_conflict(raw):
        return ParseOutcome(classification="uncertain", error="Range detected for advance amount.")

    nums = extract_numbers(raw)
    if not nums:
        if _is_off_topic(raw):
            return ParseOutcome(classification="off_topic", error="Off-topic response for advance.")
        return ParseOutcome(classification="uncertain", error="Could not identify advance amount or whether no advance is needed.")

    # Main advance amount is first number (or largest if monthly deduction also mentioned)
    amount = nums[0]
    deduction_amt: int | None = None
    duration_months: int | None = None

    if len(nums) >= 2:
        # Check if second number is tagged with months/mahine (word-boundary guarded so "monthly" won't match)
        m_dur = re.search(r"(\d+)\s*(?:months?|mahine|महीने)(?!\w)", lowered)
        if m_dur:
            duration_months = int(m_dur.group(1))
        if method == "monthly_deduction":
            # If user wrote "5000 advance 1000 monthly deduction", nums[0]=5000, nums[1]=1000
            if nums[1] <= nums[0] and (duration_months is None or int(nums[1]) != duration_months):
                deduction_amt = int(nums[1])

    if not amount.is_integer() or amount < 0 or amount > 1_000_000:
        return ParseOutcome(classification="uncertain", error="Advance amount must be an integer between 0 and 10,00,000.")

    amt_int = int(amount)
    if amt_int == 0:
        return ParseOutcome(
            classification="concrete",
            value={
                "amount_inr": 0,
                "repayment_method": "none",
                "deduction_amount_inr": None,
                "repayment_duration_months": None,
            },
        )

    return ParseOutcome(
        classification="concrete",
        value={
            "amount_inr": amt_int,
            "repayment_method": method,
            "deduction_amount_inr": deduction_amt,
            "repayment_duration_months": duration_months,
        },
    )


def _parse_notice_period(raw: str) -> ParseOutcome:
    if _has_range_conflict(raw):
        return ParseOutcome(classification="uncertain", error="Range detected for notice period.")

    lowered = normalize_digits_text(raw).lower()
    no_notice_markers = [
        "no notice", "immediate", "immediately", "same day", "zero",
        "कोई नोटिस नहीं", "नोटिस नहीं", "तुरंत", "तुरन्त", "koi notice nahi", "notice nahi", "turant",
    ]
    nums = extract_numbers(raw)
    if not nums:
        if any(m in lowered for m in no_notice_markers):
            return ParseOutcome(
                classification="concrete",
                value={"days": 0, "normalized_from_months": False, "original_months": None},
            )
        if _is_off_topic(raw):
            return ParseOutcome(classification="off_topic", error="Off-topic response for notice period.")
        return ParseOutcome(classification="uncertain", error="Could not detect notice period duration.")

    if len(set(nums)) > 1:
        return ParseOutcome(classification="uncertain", error="Multiple durations detected for notice period.")

    qty = float(nums[0])
    is_months = any(m in lowered for m in ("month", "months", "mahina", "mahine", "महीना", "महीने", "माह"))
    is_weeks = any(m in lowered for m in ("week", "weeks", "hafta", "hafte", "हफ्ता", "हफ्ते", "सप्ताह"))

    if is_months:
        days = int(round(qty * 30))
        if days < 0 or days > 365:
            return ParseOutcome(classification="uncertain", error="Notice period must be between 0 and 365 days.")
        return ParseOutcome(
            classification="concrete",
            value={"days": days, "normalized_from_months": True, "original_months": qty},
            normalization_note_en=f"Normalized {qty:g} month(s) as {days} days (30 days/month prototype rule; not a legal standard).",
            normalization_note_hi=f"{qty:g} महीने को {days} दिन के रूप में बदला गया (प्रोटोटाइप नियम: 30 दिन/माह; यह कोई कानूनी मानक नहीं है)।",
        )

    if is_weeks:
        days = int(round(qty * 7))
        if days < 0 or days > 365:
            return ParseOutcome(classification="uncertain", error="Notice period must be between 0 and 365 days.")
        return ParseOutcome(
            classification="concrete",
            value={"days": days, "normalized_from_months": False, "original_months": None},
        )

    if not qty.is_integer() or qty < 0 or qty > 365:
        return ParseOutcome(classification="uncertain", error="Notice period must be a whole number of days between 0 and 365.")

    return ParseOutcome(
        classification="concrete",
        value={"days": int(qty), "normalized_from_months": False, "original_months": None},
    )


def build_extraction_displays(
    term_key: TermKey,
    raw_value: dict[str, Any],
    digit_by_digit: bool = False,
) -> tuple[dict[str, Any], str, str, str, str]:
    normalized = normalize_term_value(term_key, raw_value)
    return (
        normalized,
        format_term_display(term_key, normalized, "en"),
        format_term_display(term_key, normalized, "hi"),
        format_readback(term_key, normalized, "en", digit_by_digit=digit_by_digit),
        format_readback(term_key, normalized, "hi", digit_by_digit=digit_by_digit),
    )
