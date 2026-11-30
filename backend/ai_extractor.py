from __future__ import annotations

import concurrent.futures
import json
import re
from typing import Any, Literal, Optional
from pydantic import BaseModel, Field

from backend.config import Settings
from backend.models import (
    ConfirmationInterpretResponse,
    DutyCategory,
    ExtractionResponse,
    Language,
    RepaymentMethod,
    TermKey,
    Weekday,
)
from backend.normalizer import are_concrete_values_equal, normalize_term_value
from backend.parser import ParseOutcome, build_extraction_displays, parse_term_deterministic


class _GeminiCandidatePayload(BaseModel):
    classification: Literal["concrete", "vague", "uncertain", "off_topic"]
    amount_inr: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    explicit_zero: bool = False
    daily_hours: Optional[float] = Field(default=None, ge=0.5, le=24.0)
    no_weekly_off: Optional[bool] = None
    days: Optional[list[Weekday]] = None
    days_per_month: Optional[int] = Field(default=None, ge=0, le=31)
    duty_categories: Optional[list[DutyCategory]] = None
    other_text: Optional[str] = None
    repayment_method: Optional[RepaymentMethod] = None
    deduction_amount_inr: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    repayment_duration_months: Optional[int] = Field(default=None, ge=1, le=120)
    notice_days: Optional[int] = Field(default=None, ge=0, le=365)
    normalized_from_months: bool = False
    original_months: Optional[float] = Field(default=None, gt=0, le=12.5)
    reason: Optional[str] = None


class _GeminiConfirmationPayload(BaseModel):
    intent: Literal["affirm", "reject", "correction", "repeat", "unclear"]
    corrected_utterance: Optional[str] = None
    reason: Optional[str] = None


def _convert_gemini_payload(term_key: TermKey, payload: _GeminiCandidatePayload) -> ParseOutcome:
    if payload.classification != "concrete":
        return ParseOutcome(classification=payload.classification, error=payload.reason)

    try:
        if term_key == "salary":
            if payload.amount_inr is None:
                return ParseOutcome(classification="uncertain", error="Missing salary amount in AI output.")
            if payload.amount_inr == 0 and not payload.explicit_zero:
                return ParseOutcome(classification="uncertain", error="Zero salary not explicitly stated.")
            val = normalize_term_value("salary", {"amount_inr": payload.amount_inr, "explicit_zero": payload.explicit_zero})
            return ParseOutcome(
                classification="concrete",
                value=val,
                requires_explicit_zero_confirm=(val["amount_inr"] == 0),
            )

        if term_key == "hours":
            if payload.daily_hours is None:
                return ParseOutcome(classification="uncertain", error="Missing daily hours in AI output.")
            val = normalize_term_value("hours", {"daily_hours": payload.daily_hours})
            return ParseOutcome(classification="concrete", value=val)

        if term_key == "weekly_off":
            val = normalize_term_value(
                "weekly_off",
                {"no_weekly_off": bool(payload.no_weekly_off), "days": payload.days or []},
            )
            return ParseOutcome(classification="concrete", value=val)

        if term_key == "paid_leave":
            if payload.days_per_month is None:
                return ParseOutcome(classification="uncertain", error="Missing paid leave days in AI output.")
            val = normalize_term_value("paid_leave", {"days_per_month": payload.days_per_month})
            return ParseOutcome(classification="concrete", value=val)

        if term_key == "duties":
            val = normalize_term_value(
                "duties",
                {"categories": payload.duty_categories or [], "other_text": payload.other_text},
            )
            return ParseOutcome(classification="concrete", value=val)

        if term_key == "advance":
            if payload.amount_inr is None:
                return ParseOutcome(classification="uncertain", error="Missing advance amount in AI output.")
            method = payload.repayment_method or ("none" if payload.amount_inr == 0 else "unspecified")
            val = normalize_term_value(
                "advance",
                {
                    "amount_inr": payload.amount_inr,
                    "repayment_method": method,
                    "deduction_amount_inr": payload.deduction_amount_inr,
                    "repayment_duration_months": payload.repayment_duration_months,
                },
            )
            return ParseOutcome(classification="concrete", value=val)

        if term_key == "notice_period":
            if payload.notice_days is None:
                return ParseOutcome(classification="uncertain", error="Missing notice days in AI output.")
            val = normalize_term_value(
                "notice_period",
                {
                    "days": payload.notice_days,
                    "normalized_from_months": payload.normalized_from_months,
                    "original_months": payload.original_months,
                },
            )
            note_en = None
            note_hi = None
            if val["normalized_from_months"] and val["original_months"] is not None:
                m = val["original_months"]
                d = val["days"]
                note_en = f"Normalized {m:g} month(s) as {d} days (30 days/month prototype rule; not a legal standard)."
                note_hi = f"{m:g} महीने को {d} दिन के रूप में बदला गया (प्रोटोटाइप नियम: 30 दिन/माह; यह कोई कानूनी मानक नहीं है)।"
            return ParseOutcome(
                classification="concrete",
                value=val,
                normalization_note_en=note_en,
                normalization_note_hi=note_hi,
            )
    except Exception as exc:
        return ParseOutcome(classification="uncertain", error=f"AI structured output validation failed: {exc}")

    return ParseOutcome(classification="uncertain", error="Unsupported term.")


def _select_thinking_level(model_name: str) -> str:
    lowered = model_name.lower()
    if "flash-lite" in lowered or "3.5" in lowered or "3.6" in lowered:
        return "minimal"
    return "low"


class GeminiExtractorClient:
    """Thin wrapper over google-genai Interactions API with store=False and strict schema validation."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    @property
    def is_configured(self) -> bool:
        return bool(self.settings.gemini_api_key and self.settings.gemini_api_key.strip())

    def _call_sync(self, term_key: TermKey, utterance: str, language: Language, timeout: float) -> _GeminiCandidatePayload:
        from google import genai

        client = genai.Client(api_key=self.settings.gemini_api_key.strip())
        prompt = (
            "You are a neutral structured term extractor for domestic-work employment terms in India.\n"
            f"Target term: {term_key}\n"
            f"Participant language: {language}\n"
            "Target fields by term_key:\n"
            "- salary: set amount_inr (integer INR) and explicit_zero.\n"
            "- hours: set daily_hours (0.5 to 24.0).\n"
            "- weekly_off: set no_weekly_off (bool) and days (list of mon..sun).\n"
            "- paid_leave: set days_per_month (integer 0 to 31).\n"
            "- duties: set duty_categories (cooking, sweeping, mopping, utensils, laundry, other) and other_text.\n"
            "- advance: set amount_inr, repayment_method (none, monthly_deduction, lump_sum, unspecified), deduction_amount_inr, repayment_duration_months.\n"
            "- notice_period: set notice_days (0 to 365), normalized_from_months, original_months.\n"
            "Rules:\n"
            "1. Never invent missing values or guess ranges (e.g., '8 to 10 hours' or '10 ya 12 hazaar' -> classify as 'uncertain').\n"
            "2. If the statement is vague ('later', 'as needed', 'baad mein', 'tay karenge', 'depends'), classify as 'vague'.\n"
            "3. If the statement is unrelated to the target term, classify as 'off_topic'.\n"
            "4. If the statement gives multiple conflicting options or is unclear, classify as 'uncertain'.\n"
            "5. For salary=0, set explicit_zero=true ONLY if the speaker explicitly stated zero/no salary.\n"
            "6. For notice_period given in months, convert using 30 days per month, set normalized_from_months=true and original_months.\n"
            "7. For advance=0 or 'no advance', set amount_inr=0 and repayment_method='none'. If amount>0 and repayment not stated, use repayment_method='unspecified'.\n"
            f"Speaker utterance: {json.dumps(utterance, ensure_ascii=False)}"
        )
        interaction = client.interactions.create(
            model=self.settings.gemini_model,
            input=prompt,
            store=False,
            generation_config={"thinking_level": _select_thinking_level(self.settings.gemini_model)},
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": _GeminiCandidatePayload.model_json_schema(),
            },
            timeout=timeout,
        )
        output_text = getattr(interaction, "output_text", None)
        if not output_text:
            raise ValueError("Empty response from Gemini API.")
        return _GeminiCandidatePayload.model_validate_json(output_text)

    def extract(self, term_key: TermKey, utterance: str, language: Language) -> _GeminiCandidatePayload:
        timeout = max(1.0, float(self.settings.zubaan_ai_timeout_seconds))
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        future = pool.submit(self._call_sync, term_key, utterance, language, timeout)
        try:
            return future.result(timeout=timeout)
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

    def _interpret_confirm_sync(
        self,
        term_key: TermKey | Literal["additional"],
        utterance: str,
        language: Language,
        timeout: float,
    ) -> _GeminiConfirmationPayload:
        from google import genai

        client = genai.Client(api_key=self.settings.gemini_api_key.strip())
        prompt = (
            "You are classifying a participant's reply to a read-back confirmation prompt in Zubaan (India work terms app).\n"
            "The system just read back a proposed term value and asked: 'Is that right?' / 'क्या यह सही है?'.\n"
            f"Term key: {term_key}\n"
            f"Participant UI language: {language}\n"
            "Classify into one exact intent:\n"
            "- affirm: Participant explicitly confirms YES (e.g., 'yes', 'haan', 'hanji', 'bilkul', 'sahi hai', 'theek hai', 'yes that is right', 'correct', 'confirm', 'हाँ', 'बिल्कुल', 'सही है', 'ठीक है').\n"
            "- reject: Participant rejects or asks to change WITHOUT providing a replacement value yet (e.g., 'no', 'nahi', 'galat', 'wrong', 'change it', 'नहीं', 'गलत', 'बदलो').\n"
            "- correction: Participant rejects OR directly supplies a corrected replacement value (e.g., 'no make it 12000', 'nahi barah hazaar', 'actually 9 hours', 'make it sunday'). Set corrected_utterance to the new replacement phrase cleanly.\n"
            "- repeat: Participant asks to hear the value again ('repeat', 'phir se', 'dobara', 'फिर से').\n"
            "- unclear: Hesitant, unsure, conditional, silence, or off-topic ('maybe', 'not sure', 'dekhte hain', 'shayad', 'baad mein'). Never treat uncertainty as affirm.\n"
            f"Participant reply: {json.dumps(utterance, ensure_ascii=False)}"
        )
        interaction = client.interactions.create(
            model=self.settings.gemini_model,
            input=prompt,
            store=False,
            generation_config={"thinking_level": _select_thinking_level(self.settings.gemini_model)},
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": _GeminiConfirmationPayload.model_json_schema(),
            },
            timeout=timeout,
        )
        output_text = getattr(interaction, "output_text", None)
        if not output_text:
            raise ValueError("Empty response from Gemini API.")
        return _GeminiConfirmationPayload.model_validate_json(output_text)

    def interpret_confirmation(
        self,
        term_key: TermKey | Literal["additional"],
        utterance: str,
        language: Language,
    ) -> _GeminiConfirmationPayload:
        timeout = max(1.0, float(self.settings.zubaan_ai_timeout_seconds))
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        future = pool.submit(self._interpret_confirm_sync, term_key, utterance, language, timeout)
        try:
            return future.result(timeout=timeout)
        finally:
            pool.shutdown(wait=False, cancel_futures=True)


def extract_term_candidate(
    *,
    term_key: TermKey,
    utterance: str,
    language: Language,
    attempt: int,
    settings: Settings,
    ai_client: Any | None = None,
) -> ExtractionResponse:
    """
    Extract candidate structured value from utterance.
    Always runs deterministic parser; invokes Gemini only if configured,
    never hides disagreement between deterministic parser and AI,
    and honestly reports fallback mode if AI is unavailable or errors.
    """
    det = parse_term_deterministic(term_key, utterance)
    digit_by_digit = attempt >= 3

    client = ai_client if ai_client is not None else GeminiExtractorClient(settings)
    ai_configured = bool(getattr(client, "is_configured", False))

    if not ai_configured:
        return _build_response_from_outcome(
            term_key=term_key,
            outcome=det,
            digit_by_digit=digit_by_digit,
            source="deterministic_fallback",
            ai_available=False,
            ai_note="AI mode is unavailable (GEMINI_API_KEY not configured). Using deterministic parser fallback.",
        )

    # AI is configured: invoke safely with timeout & validation handling
    try:
        raw_ai = client.extract(term_key, utterance, language)
        ai_payload = (
            raw_ai
            if isinstance(raw_ai, _GeminiCandidatePayload)
            else _GeminiCandidatePayload.model_validate(raw_ai)
        )
        ai_out = _convert_gemini_payload(term_key, ai_payload)
    except concurrent.futures.TimeoutError:
        return _build_response_from_outcome(
            term_key=term_key,
            outcome=det,
            digit_by_digit=digit_by_digit,
            source="deterministic_fallback",
            ai_available=False,
            ai_note="AI extraction timed out; fell back to deterministic parser.",
        )
    except Exception as exc:
        msg = str(exc).lower()
        if "quota" in msg or "429" in msg or "resource_exhausted" in msg or "rate limit" in msg:
            reason = "AI quota or rate limit exceeded; fell back to deterministic parser."
        elif "api_key" in msg or "api key" in msg or "401" in msg or "403" in msg or "permission_denied" in msg or "unauthenticated" in msg:
            reason = "AI authentication failed (invalid or unauthorized key); fell back to deterministic parser."
        elif "not_found" in msg or "404" in msg or ("model" in msg and ("not found" in msg or "invalid" in msg or "unsupported" in msg)):
            reason = "Configured Gemini model is unavailable; fell back to deterministic parser."
        elif "500" in msg or "502" in msg or "503" in msg or "504" in msg or "connection" in msg or "http" in msg:
            reason = "AI service HTTP/network error; fell back to deterministic parser."
        else:
            reason = "AI response could not be validated; fell back to deterministic parser."
        return _build_response_from_outcome(
            term_key=term_key,
            outcome=det,
            digit_by_digit=digit_by_digit,
            source="deterministic_fallback",
            ai_available=False,
            ai_note=reason,
        )

    # Reconcile deterministic parser and AI output honestly (Section 11)
    if det.classification == "concrete" and ai_out.classification == "concrete":
        if det.value is not None and ai_out.value is not None and not are_concrete_values_equal(term_key, det.value, ai_out.value):
            _, det_en, det_hi, _, _ = build_extraction_displays(term_key, det.value, digit_by_digit=False)
            _, ai_en, ai_hi, _, _ = build_extraction_displays(term_key, ai_out.value, digit_by_digit=False)
            return ExtractionResponse(
                term_key=term_key,
                classification="conflict",
                candidate_value=None,
                display_en=f"Clarification needed: heard {det_en} or {ai_en}",
                display_hi=f"स्पष्टीकरण आवश्यक: {det_hi} या {ai_hi}?",
                readback_en="Two different interpretations were detected. Please repeat clearly or type the exact number.",
                readback_hi="दो अलग-अलग मान समझ आए हैं। कृपया स्पष्ट रूप से फिर बोलें या सही संख्या लिखें।",
                conflict_details={
                    "deterministic": det.value,
                    "ai": ai_out.value,
                    "deterministic_display_en": det_en,
                    "ai_display_en": ai_en,
                },
                extraction_source="conflict_check",
                ai_available=True,
                ai_note="Parser and AI disagreed; explicit clarification required.",
                validation_errors=["Deterministic parser and AI produced conflicting interpretations."],
            )
        # Agreement -> return deterministic/AI candidate
        return _build_response_from_outcome(
            term_key=term_key,
            outcome=det,
            digit_by_digit=digit_by_digit,
            source="gemini_assisted",
            ai_available=True,
            ai_note=f"Extracted with Gemini ({settings.gemini_model}) and verified by schema.",
        )

    if det.classification == "concrete":
        return _build_response_from_outcome(
            term_key=term_key,
            outcome=det,
            digit_by_digit=digit_by_digit,
            source="deterministic_fallback",
            ai_available=True,
            ai_note="Structured candidate parsed deterministically.",
        )

    if ai_out.classification == "concrete":
        return _build_response_from_outcome(
            term_key=term_key,
            outcome=ai_out,
            digit_by_digit=digit_by_digit,
            source="gemini_assisted",
            ai_available=True,
            ai_note=f"Extracted with Gemini ({settings.gemini_model}); please confirm read-back.",
        )

    # Prefer vague or off_topic when explicitly detected by AI or deterministic parser
    if ai_out.classification == "vague":
        chosen = ai_out
    elif det.classification == "vague":
        chosen = det
    elif ai_out.classification == "off_topic":
        chosen = ai_out
    else:
        chosen = det
    return _build_response_from_outcome(
        term_key=term_key,
        outcome=chosen,
        digit_by_digit=digit_by_digit,
        source="gemini_assisted",
        ai_available=True,
        ai_note=None,
    )


def _build_response_from_outcome(
    *,
    term_key: TermKey,
    outcome: ParseOutcome,
    digit_by_digit: bool,
    source: Literal["deterministic_fallback", "gemini_assisted", "conflict_check"],
    ai_available: bool,
    ai_note: str | None,
) -> ExtractionResponse:
    if outcome.classification == "concrete" and outcome.value is not None:
        norm, disp_en, disp_hi, rb_en, rb_hi = build_extraction_displays(
            term_key, outcome.value, digit_by_digit=digit_by_digit
        )
        return ExtractionResponse(
            term_key=term_key,
            classification="concrete",
            candidate_value=norm,
            display_en=disp_en,
            display_hi=disp_hi,
            readback_en=rb_en,
            readback_hi=rb_hi,
            requires_explicit_zero_confirm=outcome.requires_explicit_zero_confirm,
            normalization_note_en=outcome.normalization_note_en,
            normalization_note_hi=outcome.normalization_note_hi,
            extraction_source=source,
            ai_available=ai_available,
            ai_note=ai_note,
        )

    if outcome.classification == "vague":
        return ExtractionResponse(
            term_key=term_key,
            classification="vague",
            display_en="Unclear / open-ended ('decide later' or flexible)",
            display_hi="अस्पष्ट / तय नहीं ('बाद में तय करेंगे')",
            readback_en="This sounds open-ended rather than a specific number or term. You can try stating a specific value or mark it unclear.",
            readback_hi="यह अभी निश्चित नहीं लग रहा है। आप कोई निश्चित मान बता सकते हैं या इसे अस्पष्ट रख सकते हैं।",
            extraction_source=source,
            ai_available=ai_available,
            ai_note=ai_note,
            validation_errors=[outcome.error] if outcome.error else [],
        )

    return ExtractionResponse(
        term_key=term_key,
        classification="off_topic" if outcome.classification == "off_topic" else "uncertain",
        display_en="Could not extract a clear value",
        display_hi="स्पष्ट मान समझ नहीं आया",
        readback_en=outcome.error or "I could not catch a clear value. Please repeat.",
        readback_hi="स्पष्ट उत्तर समझ नहीं आया। कृपया फिर से बताएं।",
        extraction_source=source,
        ai_available=ai_available,
        ai_note=ai_note,
        validation_errors=[outcome.error] if outcome.error else ["Extraction uncertain."],
    )


_CONFIRM_NEGATIVE_RE = re.compile(
    r"(?:^|\b)(no|nope|not|wrong|incorrect|change|edit|modify|actually|nahi|nahin|naa|galat|badlo|badalna|alag)(?:\b|$)|नहीं|ना\b|गलत|बदलो|बदलना|सुधार",
    re.IGNORECASE,
)
_CONFIRM_REPEAT_RE = re.compile(
    r"(?:^|\b)(repeat|again|pardon|what|phir se|fir se|dobara|dubara|ek baar aur|sunao)(?:\b|$)|फिर\s*से|दोबारा|एक\s*बार\s*और|दोहराएं",
    re.IGNORECASE,
)
_CONFIRM_UNCERTAIN_RE = re.compile(
    r"(?:^|\b)(maybe|perhaps|unsure|not sure|depends|later|shayad|pata nahi|baad mein|dekhte|soch)(?:\b|$)|शायद|पता\s*नहीं|बाद\s*में|देखते|सोच",
    re.IGNORECASE,
)
_CONFIRM_AFFIRM_RE = re.compile(
    r"(?:^|\b)(yes|yeah|yep|yup|correct|right|confirm|confirmed|ok|okay|fine|agreed|true|sure|exactly|perfect|"
    r"haan|ha|han|hanji|haanji|ji haan|ji ha|ji|bilkul|sahi|sahi hai|ekdam sahi|theek|theek hai|thik|thik hai|pakka|kar do)(?:\b|$)|"
    r"हाँ|हां|जी\s*हाँ|जी\s*हां|बिल्कुल|बिलकुल|सही|ठीक|पक्का|कन्फर्म",
    re.IGNORECASE,
)
_STRIP_NEG_PREFIX_RE = re.compile(
    r"^\s*(?:no+|nope|nahi|nahin|na+|galat(?:\s*hai)?|wrong|incorrect|actually|sorry|change(?:\s+it)?(?:\s+to)?|"
    r"make(?:\s+it)?|it(?:'s|\s+is)?|nahi\s+bhai|नहीं|गलत(?:\s*है)?|बदलो|अरे)[,:\s\-]*",
    re.IGNORECASE,
)


def _interpret_confirmation_deterministic(utterance: str) -> tuple[Literal["affirm", "reject", "correction", "repeat", "unclear"], str | None]:
    raw = utterance.strip()
    if not raw:
        return "unclear", None

    if _CONFIRM_UNCERTAIN_RE.search(raw):
        return "unclear", None

    if _CONFIRM_REPEAT_RE.search(raw):
        return "repeat", None

    if _CONFIRM_NEGATIVE_RE.search(raw):
        stripped = _STRIP_NEG_PREFIX_RE.sub("", raw).strip(" ,.!?;।")
        stripped = _STRIP_NEG_PREFIX_RE.sub("", stripped).strip(" ,.!?;।")
        if stripped and stripped.lower() not in {"hai", "ji", "it", "that", "please", "karo", "करो", "है", "जी"}:
            return "correction", stripped
        return "reject", None

    if _CONFIRM_AFFIRM_RE.search(raw):
        # Ensure participant did not add a brand-new concrete number alongside 'yes' (e.g. 'haan 12000')
        has_digits = bool(re.search(r"\d", raw))
        if not has_digits:
            return "affirm", None
        return "correction", raw

    return "unclear", None


def interpret_confirmation_response(
    *,
    term_key: TermKey | Literal["additional"],
    utterance: str,
    language: Language,
    settings: Settings,
    ai_client: Any | None = None,
) -> ConfirmationInterpretResponse:
    """
    Separate read-back confirmation interpreter.
    Handles affirmative ('Yes'/'Haan'/'Sahi hai'/'Bilkul'), negative ('No'/'Nahi'),
    inline correction ('Nahi 12000'), and repeat requests without confusing them with salary extraction.
    """
    det_intent, det_corrected = _interpret_confirmation_deterministic(utterance)
    client = ai_client if ai_client is not None else GeminiExtractorClient(settings)
    ai_configured = bool(getattr(client, "is_configured", False)) and hasattr(client, "interpret_confirmation")

    if not ai_configured:
        return ConfirmationInterpretResponse(
            intent=det_intent,
            corrected_utterance=det_corrected,
            source="deterministic_fallback",
            ai_available=False,
            note="Interpreted confirmation intent using deterministic EN/HI/Hinglish rules.",
        )

    try:
        raw_ai = client.interpret_confirmation(term_key, utterance, language)
        ai_payload = (
            raw_ai
            if isinstance(raw_ai, _GeminiConfirmationPayload)
            else _GeminiConfirmationPayload.model_validate(raw_ai)
        )
    except Exception:
        return ConfirmationInterpretResponse(
            intent=det_intent,
            corrected_utterance=det_corrected,
            source="deterministic_fallback",
            ai_available=False,
            note="Gemini confirmation interpretation unavailable or timed out; used deterministic rules.",
        )

    # Never mark affirm if deterministic saw negation or uncertainty
    if ai_payload.intent == "affirm" and det_intent in ("reject", "correction", "unclear") and _CONFIRM_NEGATIVE_RE.search(utterance):
        return ConfirmationInterpretResponse(
            intent=det_intent,
            corrected_utterance=det_corrected,
            source="gemini_assisted",
            ai_available=True,
            note="Negation phrase prevented unsafe affirmation.",
        )

    if ai_payload.intent == "correction":
        cleaned = (ai_payload.corrected_utterance or det_corrected or utterance).strip()
        return ConfirmationInterpretResponse(
            intent="correction",
            corrected_utterance=cleaned,
            source="gemini_assisted",
            ai_available=True,
            note=ai_payload.reason,
        )

    # Trust deterministic affirmative for clear single-intent replies if AI returned unclear,
    # and trust AI when both align cleanly.
    if ai_payload.intent == "affirm" or (det_intent == "affirm" and ai_payload.intent != "reject"):
        if ai_payload.intent in ("reject", "correction"):
            chosen_intent = ai_payload.intent
        else:
            chosen_intent = "affirm"
        return ConfirmationInterpretResponse(
            intent=chosen_intent,
            corrected_utterance=None,
            source="gemini_assisted",
            ai_available=True,
            note=ai_payload.reason,
        )

    if ai_payload.intent == "unclear" and det_intent in ("reject", "repeat"):
        return ConfirmationInterpretResponse(
            intent=det_intent,
            corrected_utterance=det_corrected,
            source="gemini_assisted",
            ai_available=True,
            note=None,
        )

    return ConfirmationInterpretResponse(
        intent=ai_payload.intent,
        corrected_utterance=det_corrected if ai_payload.intent == "correction" else None,
        source="gemini_assisted",
        ai_available=True,
        note=ai_payload.reason,
    )
