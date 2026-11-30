from __future__ import annotations

from backend.parser import extract_numbers, parse_term_deterministic


def test_latin_and_devanagari_digits():
    assert extract_numbers("₹12,500") == [12500.0]
    assert extract_numbers("१२,००० रुपये") == [12000.0]
    assert extract_numbers("१,००,०००") == [100000.0]


def test_english_and_hindi_words_and_compounds():
    assert extract_numbers("twelve thousand five hundred rupees") == [12500.0]
    assert extract_numbers("एक हज़ार पाँच सौ रुपये") == [1500.0]
    assert extract_numbers("बारह हज़ार") == [12000.0]
    assert extract_numbers("पंद्रह सौ") == [1500.0]
    assert extract_numbers("one lakh twenty thousand") == [120000.0]


def test_colloquials_and_shorthand():
    assert extract_numbers("6k") == [6000.0]
    assert extract_numbers("8.5k") == [8500.0]
    assert extract_numbers("डेढ़ घंटा") == [1.5]
    assert extract_numbers("ढाई हज़ार") == [2500.0]
    assert extract_numbers("साढ़े आठ घंटे") == [8.5]
    assert extract_numbers("साढ़े दस हज़ार") == [10500.0]
    assert extract_numbers("dedh ghanta") == [1.5]
    assert extract_numbers("dhai") == [2.5]
    assert extract_numbers("saadhe saat") == [7.5]


def test_salary_parsing_and_zero_handling():
    ok = parse_term_deterministic("salary", "दस हज़ार रुपये")
    assert ok.classification == "concrete"
    assert ok.value == {"amount_inr": 10000, "explicit_zero": False}

    zero = parse_term_deterministic("salary", "0 rupees")
    assert zero.classification == "concrete"
    assert zero.value == {"amount_inr": 0, "explicit_zero": True}
    assert zero.requires_explicit_zero_confirm is True

    rng = parse_term_deterministic("salary", "8000 ya 10000")
    assert rng.classification == "uncertain"

    over = parse_term_deterministic("salary", "1500000")
    assert over.classification == "uncertain"


def test_hours_parsing_fractions_and_range_rejection():
    res = parse_term_deterministic("hours", "8 ghante 30 minute")
    assert res.classification == "concrete"
    assert res.value == {"daily_hours": 8.5}

    half = parse_term_deterministic("hours", "0.5 hours")
    assert half.classification == "concrete"
    assert half.value == {"daily_hours": 0.5}

    bad = parse_term_deterministic("hours", "8 to 10 hours")
    assert bad.classification == "uncertain"


def test_weekly_off_and_no_off():
    sun_wed = parse_term_deterministic("weekly_off", "रविवार और बुधवार")
    assert sun_wed.classification == "concrete"
    assert sun_wed.value == {"no_weekly_off": False, "days": ["wed", "sun"]}

    none = parse_term_deterministic("weekly_off", "कोई छुट्टी नहीं")
    assert none.classification == "concrete"
    assert none.value == {"no_weekly_off": True, "days": []}


def test_paid_leave_zero_and_bounds():
    z = parse_term_deterministic("paid_leave", "0 days")
    assert z.classification == "concrete"
    assert z.value == {"days_per_month": 0}

    bad = parse_term_deterministic("paid_leave", "40 days")
    assert bad.classification == "uncertain"


def test_duties_and_other_text():
    d = parse_term_deterministic("duties", "खाना बनाना, झाड़ू, पोंछा और डस्टिंग")
    assert d.classification == "concrete"
    assert d.value == {"categories": ["cooking", "sweeping", "mopping", "other"], "other_text": "dusting"}


def test_advance_distinction():
    none = parse_term_deterministic("advance", "कोई एडवांस नहीं")
    assert none.classification == "concrete"
    assert none.value == {
        "amount_inr": 0,
        "repayment_method": "none",
        "deduction_amount_inr": None,
        "repayment_duration_months": None,
    }

    unknown = parse_term_deterministic("advance", "पता नहीं बाद में तय करेंगे")
    assert unknown.classification == "vague"

    monthly = parse_term_deterministic("advance", "5000 advance 1000 monthly deduction for 5 months")
    assert monthly.classification == "concrete"
    assert monthly.value == {
        "amount_inr": 5000,
        "repayment_method": "monthly_deduction",
        "deduction_amount_inr": 1000,
        "repayment_duration_months": 5,
    }


def test_notice_period_month_normalization():
    m = parse_term_deterministic("notice_period", "1 month")
    assert m.classification == "concrete"
    assert m.value == {"days": 30, "normalized_from_months": True, "original_months": 1.0}
    assert m.normalization_note_en is not None

    h = parse_term_deterministic("notice_period", "डेढ़ महीना")
    assert h.classification == "concrete"
    assert h.value == {"days": 45, "normalized_from_months": True, "original_months": 1.5}


def test_vague_and_off_topic_detection():
    v = parse_term_deterministic("salary", "We'll decide later as needed")
    assert v.classification == "vague"

    ot = parse_term_deterministic("salary", "Today cricket match weather is nice")
    assert ot.classification == "off_topic"
