from __future__ import annotations

import base64
import concurrent.futures

from fastapi.testclient import TestClient

from backend.ai_extractor import extract_term_candidate, interpret_confirmation_response
from backend.config import Settings
from backend.main import create_app
from backend.transcriber import transcribe_audio_ephemeral


class _StubAIClient:
    def __init__(self, *, configured: bool = True, payload=None, exc: Exception | None = None, confirm_payload=None):
        self.is_configured = configured
        self._payload = payload
        self._exc = exc
        self._confirm_payload = confirm_payload

    def extract(self, term_key, utterance, language):
        if self._exc is not None:
            raise self._exc
        return self._payload

    def interpret_confirmation(self, term_key, utterance, language):
        if self._exc is not None:
            raise self._exc
        return self._confirm_payload


def test_ai_unavailable_honest_fallback():
    settings = Settings(gemini_api_key="")
    res = extract_term_candidate(
        term_key="salary",
        utterance="12,000 rupees",
        language="en",
        attempt=1,
        settings=settings,
    )
    assert res.ai_available is False
    assert res.extraction_source == "deterministic_fallback"
    assert res.classification == "concrete"
    assert res.candidate_value == {"amount_inr": 12000, "explicit_zero": False}


def test_invalid_ai_response_falls_back_safely():
    settings = Settings(gemini_api_key="dummy-key")
    bad_stub = _StubAIClient(payload={"classification": "not_a_valid_enum"})
    res = extract_term_candidate(
        term_key="salary",
        utterance="10,000 rupees",
        language="en",
        attempt=1,
        settings=settings,
        ai_client=bad_stub,
    )
    assert res.ai_available is False
    assert res.extraction_source == "deterministic_fallback"
    assert res.candidate_value == {"amount_inr": 10000, "explicit_zero": False}


def test_ai_timeout_and_quota_error_handled_honestly():
    settings = Settings(gemini_api_key="dummy-key")
    timeout_stub = _StubAIClient(exc=concurrent.futures.TimeoutError())
    res_to = extract_term_candidate(
        term_key="hours",
        utterance="8 hours",
        language="en",
        attempt=1,
        settings=settings,
        ai_client=timeout_stub,
    )
    assert res_to.ai_available is False
    assert res_to.candidate_value == {"daily_hours": 8.0}

    quota_stub = _StubAIClient(exc=RuntimeError("429 RESOURCE_EXHAUSTED quota exceeded"))
    res_q = extract_term_candidate(
        term_key="hours",
        utterance="8 hours",
        language="en",
        attempt=1,
        settings=settings,
        ai_client=quota_stub,
    )
    assert res_q.ai_available is False
    assert "quota" in (res_q.ai_note or "").lower()


def test_ai_invalid_key_invalid_model_http_error_and_out_of_bounds_values():
    settings = Settings(gemini_api_key="dummy-key", gemini_model="bad-model")

    bad_key_stub = _StubAIClient(exc=RuntimeError("401 API_KEY_INVALID"))
    res_k = extract_term_candidate(term_key="salary", utterance="10000", language="en", attempt=1, settings=settings, ai_client=bad_key_stub)
    assert res_k.ai_available is False
    assert res_k.candidate_value == {"amount_inr": 10000, "explicit_zero": False}
    assert "authentication" in (res_k.ai_note or "").lower()

    bad_model_stub = _StubAIClient(exc=RuntimeError("404 NOT_FOUND: model bad-model is not found"))
    res_m = extract_term_candidate(term_key="salary", utterance="10000", language="en", attempt=1, settings=settings, ai_client=bad_model_stub)
    assert res_m.ai_available is False
    assert "model" in (res_m.ai_note or "").lower()

    http_stub = _StubAIClient(exc=RuntimeError("503 Service Unavailable HTTP error"))
    res_h = extract_term_candidate(term_key="hours", utterance="6 hours", language="en", attempt=1, settings=settings, ai_client=http_stub)
    assert res_h.ai_available is False
    assert "http" in (res_h.ai_note or "").lower()

    oob_stub = _StubAIClient(payload={"classification": "concrete", "amount_inr": 99999999})
    res_oob = extract_term_candidate(term_key="salary", utterance="12000", language="en", attempt=1, settings=settings, ai_client=oob_stub)
    assert res_oob.ai_available is False
    assert res_oob.candidate_value == {"amount_inr": 12000, "explicit_zero": False}


def test_ai_and_deterministic_conflict_triggers_clarification():
    settings = Settings(gemini_api_key="dummy-key")
    conflicting_stub = _StubAIClient(
        payload={"classification": "concrete", "amount_inr": 80000, "explicit_zero": False}
    )
    res = extract_term_candidate(
        term_key="salary",
        utterance="8000 rupees",
        language="en",
        attempt=1,
        settings=settings,
        ai_client=conflicting_stub,
    )
    assert res.classification == "conflict"
    assert res.candidate_value is None
    assert res.extraction_source == "conflict_check"
    assert res.conflict_details is not None


class _StubTranscriber:
    def __init__(self, *, configured: bool = True, text: str = "", exc: Exception | None = None):
        self.is_configured = configured
        self._text = text
        self._exc = exc

    def transcribe(self, audio_b64, mime_type, language):
        if self._exc is not None:
            raise self._exc
        return self._text


def test_transcribe_validation_unavailable_and_honest_errors():
    valid_audio = base64.b64encode(b"\x1aE\xdf\xa3" + b"\x00" * 200).decode("ascii")

    res_mime = transcribe_audio_ephemeral(
        audio_base64=valid_audio,
        mime_type="video/mp4",
        language="en",
        settings=Settings(gemini_api_key=""),
    )
    assert res_mime.source == "error"
    assert res_mime.error_kind == "invalid_audio"

    res_unavail = transcribe_audio_ephemeral(
        audio_base64=valid_audio,
        mime_type="audio/webm;codecs=opus",
        language="hi",
        settings=Settings(gemini_api_key=""),
    )
    assert res_unavail.source == "unavailable"
    assert res_unavail.error_kind == "unavailable"
    assert res_unavail.ai_available is False

    res_empty = transcribe_audio_ephemeral(
        audio_base64=valid_audio,
        mime_type="audio/webm",
        language="en",
        settings=Settings(gemini_api_key="dummy"),
        transcriber_client=_StubTranscriber(text="   "),
    )
    assert res_empty.error_kind == "empty_speech"
    assert res_empty.transcript == ""

    res_to = transcribe_audio_ephemeral(
        audio_base64=valid_audio,
        mime_type="audio/webm",
        language="en",
        settings=Settings(gemini_api_key="dummy"),
        transcriber_client=_StubTranscriber(exc=concurrent.futures.TimeoutError()),
    )
    assert res_to.error_kind == "timeout"

    res_ok = transcribe_audio_ephemeral(
        audio_base64=valid_audio,
        mime_type="audio/webm;codecs=opus",
        language="hi",
        settings=Settings(gemini_api_key="dummy"),
        transcriber_client=_StubTranscriber(text="₹10,000 महीना"),
    )
    assert res_ok.source == "gemini_transcribe"
    assert res_ok.ai_available is True
    assert res_ok.transcript == "₹10,000 महीना"


def test_transcribe_endpoint_and_capabilities():
    app = create_app(
        settings=Settings(gemini_api_key="dummy", zubaan_db_path=":memory:"),
        transcriber_client=_StubTranscriber(text="Ten thousand rupees"),
    )
    client = TestClient(app)
    cap = client.get("/api/capabilities").json()
    assert cap["speech_transcribe_available"] is True
    assert cap["speech_transcribe_model"] == "gemini-3.5-transcribe"

    valid_audio = base64.b64encode(b"\x1aE\xdf\xa3" + b"\x00" * 200).decode("ascii")
    resp = client.post(
        "/api/transcribe",
        json={"audio_base64": valid_audio, "mime_type": "audio/webm;codecs=opus", "language": "en"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["transcript"] == "Ten thousand rupees"
    assert body["source"] == "gemini_transcribe"


def test_confirmation_interpretation_handles_en_hi_hinglish_affirm_reject_and_correction():
    cfg_no_ai = Settings(gemini_api_key="")
    for phrase in ("Yes", "Yes, that's right", "Haan", "Bilkul", "Sahi hai", "हाँ", "बिल्कुल", "ठीक है"):
        res = interpret_confirmation_response(
            term_key="salary",
            utterance=phrase,
            language="hi",
            settings=cfg_no_ai,
        )
        assert res.intent == "affirm", f"Expected affirm for {phrase!r}, got {res.intent}"

    for phrase in ("No", "Nahi", "Galat", "नहीं"):
        res = interpret_confirmation_response(
            term_key="salary",
            utterance=phrase,
            language="hi",
            settings=cfg_no_ai,
        )
        assert res.intent == "reject", f"Expected reject for {phrase!r}, got {res.intent}"

    corr = interpret_confirmation_response(
        term_key="salary",
        utterance="Nahi, barah hazaar rupaye",
        language="hi",
        settings=cfg_no_ai,
    )
    assert corr.intent == "correction"
    assert corr.corrected_utterance and "barah hazaar" in corr.corrected_utterance.lower()

    unclear = interpret_confirmation_response(
        term_key="salary",
        utterance="Maybe baad mein dekhte hain",
        language="hi",
        settings=cfg_no_ai,
    )
    assert unclear.intent == "unclear"

    rep = interpret_confirmation_response(
        term_key="salary",
        utterance="Phir se sunao",
        language="hi",
        settings=cfg_no_ai,
    )
    assert rep.intent == "repeat"

    # Negation guard prevents an erroneous AI 'affirm' on a negative utterance
    unsafe_ai = _StubAIClient(confirm_payload={"intent": "affirm"})
    guarded = interpret_confirmation_response(
        term_key="salary",
        utterance="Nahi sahi nahi hai",
        language="hi",
        settings=Settings(gemini_api_key="dummy"),
        ai_client=unsafe_ai,
    )
    assert guarded.intent in ("reject", "correction")

    # API endpoint roundtrip
    app = create_app(settings=Settings(gemini_api_key="", zubaan_db_path=":memory:"))
    client = TestClient(app)
    r = client.post("/api/interpret-confirmation", json={"term_key": "salary", "utterance": "Haan bilkul", "language": "hi"})
    assert r.status_code == 200
    assert r.json()["intent"] == "affirm"
