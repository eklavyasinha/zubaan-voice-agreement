from __future__ import annotations

import base64
import binascii
import concurrent.futures
from typing import Any

from backend.config import Settings
from backend.models import Language, TranscriptionResponse

ALLOWED_AUDIO_MIME_MAP: dict[str, str] = {
    "audio/webm": "audio/webm",
    "audio/wav": "audio/wav",
    "audio/x-wav": "audio/wav",
    "audio/wave": "audio/wav",
    "audio/ogg": "audio/ogg",
    "audio/mp4": "audio/m4a",
    "audio/x-m4a": "audio/m4a",
    "audio/m4a": "audio/m4a",
    "audio/mp3": "audio/mp3",
    "audio/mpeg": "audio/mpeg",
    "audio/aac": "audio/aac",
    "audio/flac": "audio/flac",
    "audio/opus": "audio/opus",
}

ZUBAAN_CUSTOM_VOCAB: list[str] = [
    "rupees",
    "hazaar",
    "lakh",
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Ravivar",
    "Somvar",
    "Mangalvar",
    "Budhvar",
    "Guruvar",
    "Shukravar",
    "Shanivar",
    "chutti",
    "mahina",
    "jhadu",
    "pocha",
    "bartan",
    "khana",
    "kapde",
    "advance",
    "deduction",
    "notice",
    "paid leave",
    "baad mein",
]


def normalize_audio_mime(raw_mime: str) -> str | None:
    base = raw_mime.split(";")[0].strip().lower()
    return ALLOWED_AUDIO_MIME_MAP.get(base)


class GeminiTranscriberClient:
    """Stateless in-memory wrapper over Gemini 3.5 Transcribe (store=False, zero persistence)."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    @property
    def is_configured(self) -> bool:
        return bool(self.settings.gemini_api_key and self.settings.gemini_api_key.strip())

    def _transcribe_sync(self, audio_b64: str, mime_type: str, language: Language, timeout: float) -> str:
        from google import genai

        client = genai.Client(
            api_key=self.settings.gemini_api_key.strip(),
            http_options={"api_version": "v1beta"},
        )
        lang_order = ["hi-IN", "en-IN"] if language == "hi" else ["en-IN", "hi-IN"]
        interaction = client.interactions.create(
            model=self.settings.gemini_transcribe_model,
            input=[
                {
                    "type": "audio",
                    "data": audio_b64,
                    "mime_type": mime_type,
                }
            ],
            store=False,
            generation_config={
                "transcription_config": {
                    "language_codes": lang_order,
                    "mode": "smart",
                    "custom_vocabulary": ZUBAAN_CUSTOM_VOCAB,
                }
            },
            timeout=timeout,
        )
        output_text = getattr(interaction, "output_text", None)
        return (output_text or "").strip()

    def transcribe(self, audio_b64: str, mime_type: str, language: Language) -> str:
        timeout = max(2.0, float(self.settings.zubaan_ai_timeout_seconds))
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        future = pool.submit(self._transcribe_sync, audio_b64, mime_type, language, timeout)
        try:
            return future.result(timeout=timeout)
        finally:
            pool.shutdown(wait=False, cancel_futures=True)


def transcribe_audio_ephemeral(
    *,
    audio_base64: str,
    mime_type: str,
    language: Language,
    settings: Settings,
    transcriber_client: Any | None = None,
) -> TranscriptionResponse:
    """
    Transcribe short voice recording ephemerally without saving audio or transcript to disk/DB.
    Honest failure classification if unavailable, invalid, empty, or timed out.
    """
    normalized_mime = normalize_audio_mime(mime_type)
    if normalized_mime is None:
        return TranscriptionResponse(
            transcript="",
            source="error",
            ai_available=False,
            error_kind="invalid_audio",
            note="Unsupported audio format.",
        )

    try:
        raw_bytes = base64.b64decode(audio_base64.strip(), validate=True)
    except (binascii.Error, ValueError):
        return TranscriptionResponse(
            transcript="",
            source="error",
            ai_available=False,
            error_kind="invalid_audio",
            note="Malformed audio payload.",
        )

    if len(raw_bytes) < 64 or len(raw_bytes) > 4_500_000:
        return TranscriptionResponse(
            transcript="",
            source="error",
            ai_available=False,
            error_kind="invalid_audio",
            note="Audio clip is empty or exceeds the 4.5 MB safety limit.",
        )

    client = transcriber_client if transcriber_client is not None else GeminiTranscriberClient(settings)
    if not bool(getattr(client, "is_configured", False)):
        return TranscriptionResponse(
            transcript="",
            source="unavailable",
            ai_available=False,
            error_kind="unavailable",
            note="Gemini speech transcription is unavailable (GEMINI_API_KEY not configured).",
        )

    try:
        clean_b64 = base64.b64encode(raw_bytes).decode("ascii")
        text = client.transcribe(clean_b64, normalized_mime, language)
    except concurrent.futures.TimeoutError:
        return TranscriptionResponse(
            transcript="",
            source="error",
            ai_available=False,
            error_kind="timeout",
            note="Voice transcription timed out. Try speaking slightly shorter phrases or type below.",
        )
    except Exception as exc:
        msg = str(exc).lower()
        if "quota" in msg or "429" in msg or "resource_exhausted" in msg or "rate limit" in msg:
            kind = "quota"
            note = "Voice transcription quota or rate limit reached. Please retry shortly or type below."
        elif "api_key" in msg or "api key" in msg or "401" in msg or "403" in msg or "unauthenticated" in msg:
            kind = "auth"
            note = "Gemini authentication failed. Check local GEMINI_API_KEY configuration."
        elif "not_found" in msg or "404" in msg or "unavailable" in msg:
            kind = "unavailable"
            note = "Configured speech transcription model is unavailable."
        else:
            kind = "network"
            note = "Could not reach Gemini speech transcription service."
        return TranscriptionResponse(
            transcript="",
            source="error",
            ai_available=False,
            error_kind=kind,  # type: ignore[arg-type]
            note=note,
        )

    if not text or not text.strip():
        return TranscriptionResponse(
            transcript="",
            source="gemini_transcribe",
            ai_available=True,
            error_kind="empty_speech",
            note="No clear words were heard in the recording. Please speak closer or type below.",
        )

    return TranscriptionResponse(
        transcript=text.strip(),
        source="gemini_transcribe",
        ai_available=True,
        error_kind=None,
        note=None,
    )
