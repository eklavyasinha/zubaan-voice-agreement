from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request

from backend.ai_extractor import extract_term_candidate, interpret_confirmation_response
from backend.transcriber import transcribe_audio_ephemeral
from backend.clock import Clock
from backend.config import Settings
from backend.database import AgreementRow, Database
from backend.demo import create_demo_session
from backend.models import (
    AdditionalCorrectionRequest,
    AdditionalProposalDecisionRequest,
    ClarificationSubmitRequest,
    ConfirmationInterpretRequest,
    ConfirmationInterpretResponse,
    CorrectionSubmitRequest,
    CreateAgreementRequest,
    DeleteAgreementRequest,
    DemoLoadRequest,
    EndEarlyRequest,
    ExtractTermRequest,
    ExtractionResponse,
    FreedomCheckRequest,
    JoinAgreementRequest,
    Language,
    LanguageUpdateRequest,
    ProposalDecisionRequest,
    Role,
    SubmitAdditionalTermRequest,
    SubmitTermRequest,
    TERM_KEYS,
    TermKey,
    TermState,
    TranscribeAudioRequest,
    TranscriptionResponse,
)
from backend.normalizer import format_term_display
from backend.prompts import (
    EXACT_DISCLAIMER_EN,
    EXACT_DISCLAIMER_HI,
    NEUTRAL_CLARIFICATION_EN,
    NEUTRAL_CLARIFICATION_HI,
    OFF_TOPIC_REDIRECT_EN,
    OFF_TOPIC_REDIRECT_HI,
    SILENCE_CHECK_EN,
    SILENCE_CHECK_HI,
    TERM_QUESTIONS,
)
from backend.security import JoinRateLimiter
from backend.state_machine import (
    AdditionalTermRecord,
    StateTransitionError,
    TermRecord,
    finalize_additional_terms_if_ready,
    finalize_collection_and_compare_if_ready,
    record_collection_answer,
    submit_additional_correction,
    submit_additional_decision,
    submit_clarification_proposal,
    submit_correction_proposal,
    submit_proposal_decision,
)

router = APIRouter(prefix="/api")


def _get_db(request: Request) -> Database:
    return request.app.state.db


def _get_clock(request: Request) -> Clock:
    return request.app.state.clock


def _get_settings(request: Request) -> Settings:
    return request.app.state.settings


def _get_rate_limiter(request: Request) -> JoinRateLimiter:
    return request.app.state.rate_limiter


def _get_ai_client(request: Request) -> Any | None:
    return getattr(request.app.state, "ai_client", None)


def _get_transcriber_client(request: Request) -> Any | None:
    return getattr(request.app.state, "transcriber_client", None)


def _extract_bearer_token(
    authorization: str | None = Header(default=None),
    x_zubaan_token: str | None = Header(default=None),
) -> str:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    if x_zubaan_token:
        return x_zubaan_token.strip()
    return ""


def _require_auth(
    code: str,
    db: Database,
    raw_token: str,
) -> tuple[AgreementRow, Role]:
    if not raw_token:
        raise HTTPException(status_code=401, detail="Missing role authentication token.")
    agreement, role = db.authenticate_role(code, raw_token)
    if agreement is None:
        raise HTTPException(status_code=404, detail="Agreement not found or expired.")
    if role is None:
        raise HTTPException(status_code=403, detail="Invalid role token for this agreement.")
    return agreement, role


def _serialize_answer(term_key: TermKey, answer: Any) -> dict[str, Any] | None:
    if answer is None:
        return None
    val = answer.value
    return {
        "status": answer.status,
        "value": val,
        "vague_code": answer.vague_code,
        "missing_reason": answer.missing_reason,
        "attempts": answer.attempts,
        "display_en": format_term_display(term_key, val, "en") if answer.status == "concrete" else (
            "Unclear / open-ended" if answer.status == "vague" else "Missing / unresolved"
        ),
        "display_hi": format_term_display(term_key, val, "hi") if answer.status == "concrete" else (
            "अस्पष्ट / तय नहीं" if answer.status == "vague" else "अनुपलब्ध / अनसुलझा"
        ),
    }


def _build_summary_payload(agreement: AgreementRow) -> dict[str, Any]:
    counts = {"confirmed": 0, "not_agreed": 0, "unresolved": 0}
    items = []
    for key in TERM_KEYS:
        t_key: TermKey = key  # type: ignore[assignment]
        rec = agreement.terms[t_key]
        if rec.state == TermState.CONFIRMED and rec.proposed_value is not None:
            summary_status = "CONFIRMED"
            counts["confirmed"] += 1
            disp_en = format_term_display(t_key, rec.proposed_value, "en")
            disp_hi = format_term_display(t_key, rec.proposed_value, "hi")
            confirmed_val = rec.proposed_value
        elif rec.state == TermState.NOT_AGREED:
            summary_status = "NOT_AGREED"
            counts["not_agreed"] += 1
            disp_en = "Not Agreed"
            disp_hi = "सहमति नहीं बनी"
            confirmed_val = None
        else:
            # Never pretend an unconfirmed term is Confirmed
            summary_status = "UNRESOLVED"
            counts["unresolved"] += 1
            disp_en = "Unresolved / Incomplete"
            disp_hi = "अनसुलझा / अधूरा"
            confirmed_val = None

        w_ser = _serialize_answer(t_key, rec.worker_answer)
        e_ser = _serialize_answer(t_key, rec.employer_answer)
        norm_note_en = None
        norm_note_hi = None
        if t_key == "notice_period" and rec.proposed_value and rec.proposed_value.get("normalized_from_months"):
            m = rec.proposed_value.get("original_months")
            d = rec.proposed_value.get("days")
            norm_note_en = f"Normalized {m:g} month(s) as {d} days (30 days/month prototype rule; not a legal standard)."
            norm_note_hi = f"{m:g} महीने को {d} दिन माना गया (प्रोटोटाइप नियम: 30 दिन/माह; यह कोई कानूनी मानक नहीं है)।"

        items.append(
            {
                "term_key": key,
                "title_en": TERM_QUESTIONS[t_key]["en"]["title"],
                "title_hi": TERM_QUESTIONS[t_key]["hi"]["title"],
                "summary_status": summary_status,
                "comparison_status": rec.comparison_status.value if rec.comparison_status else None,
                "confirmed_value": confirmed_val,
                "display_en": disp_en,
                "display_hi": disp_hi,
                "worker_display_en": w_ser["display_en"] if w_ser else "Missing",
                "worker_display_hi": w_ser["display_hi"] if w_ser else "अनुपलब्ध",
                "employer_display_en": e_ser["display_en"] if e_ser else "Missing",
                "employer_display_hi": e_ser["display_hi"] if e_ser else "अनुपलब्ध",
                "normalization_note_en": norm_note_en,
                "normalization_note_hi": norm_note_hi,
                "resolution_note": rec.resolution_note,
            }
        )

    add_items = []
    for add_rec in agreement.additional_terms:
        if add_rec.state == TermState.CONFIRMED and add_rec.proposed_text:
            a_status = "CONFIRMED"
            counts["confirmed"] += 1
            disp = add_rec.proposed_text
        elif add_rec.state == TermState.NOT_AGREED:
            a_status = "NOT_AGREED"
            counts["not_agreed"] += 1
            disp = add_rec.proposed_text or add_rec.text_raw
        else:
            a_status = "UNRESOLVED"
            counts["unresolved"] += 1
            disp = add_rec.proposed_text or add_rec.text_raw
        add_items.append(
            {
                "id": add_rec.id,
                "added_by": add_rec.added_by,
                "proposed_by": add_rec.proposed_by,
                "text": disp,
                "original_text": add_rec.text_raw,
                "summary_status": a_status,
                "resolution_note": add_rec.resolution_note,
            }
        )

    return {
        "agreement_code": agreement.code,
        "date_iso": agreement.created_at.date().isoformat(),
        "created_at": agreement.created_at.isoformat(),
        "expires_at": agreement.expires_at.isoformat(),
        "is_demo": agreement.is_demo,
        "ended_early": agreement.ended_early,
        "is_complete": counts["unresolved"] == 0 and not agreement.ended_early,
        "disclaimer_en": EXACT_DISCLAIMER_EN,
        "disclaimer_hi": EXACT_DISCLAIMER_HI,
        "counts": counts,
        "terms": items,
        "additional_terms": add_items,
    }


def _build_state_response(agreement: AgreementRow, role: Role) -> dict[str, Any]:
    other_role: Role = "employer" if role == "worker" else "worker"
    my_lang = agreement.worker_language if role == "worker" else agreement.employer_language
    other_lang = agreement.employer_language if role == "worker" else agreement.worker_language
    my_freedom = agreement.worker_freedom if role == "worker" else agreement.employer_freedom
    other_freedom = agreement.employer_freedom if role == "worker" else agreement.worker_freedom
    my_consent_accepted = bool(
        agreement.worker_consent_at if role == "worker" else agreement.employer_consent_at
    )
    my_completed = agreement.worker_completed if role == "worker" else agreement.employer_completed
    other_completed = agreement.employer_completed if role == "worker" else agreement.worker_completed
    other_joined = (
        agreement.employer_token_hash is not None if role == "worker" else agreement.worker_token_hash is not None
    )

    disclosure_allowed = bool(agreement.worker_completed and agreement.employer_completed)

    my_terms: dict[str, Any] = {}
    my_answered_count = 0
    for key in TERM_KEYS:
        t_key: TermKey = key  # type: ignore[assignment]
        rec = agreement.terms[t_key]
        my_ans = rec.worker_answer if role == "worker" else rec.employer_answer
        if my_ans is not None:
            my_answered_count += 1
        my_terms[key] = _serialize_answer(t_key, my_ans)

    comparison_terms: list[dict[str, Any]] | None = None
    comparison_additional_terms: list[dict[str, Any]] | None = None
    all_resolved = False
    summary_available = False
    summary_payload = None
    record_preview = None

    my_additional_terms = [
        {
            "id": item.id,
            "added_by": item.added_by,
            "text": item.text_raw,
            "state": item.state.value,
        }
        for item in agreement.additional_terms
        if item.added_by == role
    ]

    if disclosure_allowed:
        comparison_terms = []
        resolved_count = 0
        for key in TERM_KEYS:
            t_key = key  # type: ignore[assignment]
            rec = agreement.terms[t_key]
            if rec.state in (TermState.CONFIRMED, TermState.NOT_AGREED):
                resolved_count += 1
            prop_disp_en = (
                format_term_display(t_key, rec.proposed_value, "en") if rec.proposed_value is not None else None
            )
            prop_disp_hi = (
                format_term_display(t_key, rec.proposed_value, "hi") if rec.proposed_value is not None else None
            )
            comparison_terms.append(
                {
                    "term_key": key,
                    "title_en": TERM_QUESTIONS[t_key]["en"]["title"],
                    "title_hi": TERM_QUESTIONS[t_key]["hi"]["title"],
                    "comparison_status": rec.comparison_status.value if rec.comparison_status else None,
                    "state": rec.state.value,
                    "proposal_version": rec.proposal_version,
                    "proposed_value": rec.proposed_value,
                    "proposed_display_en": prop_disp_en,
                    "proposed_display_hi": prop_disp_hi,
                    "proposed_by": rec.proposed_by,
                    "worker_answer": _serialize_answer(t_key, rec.worker_answer),
                    "employer_answer": _serialize_answer(t_key, rec.employer_answer),
                    "worker_decision": rec.worker_decision,
                    "employer_decision": rec.employer_decision,
                    "worker_clarification": _serialize_answer(t_key, rec.worker_clarification),
                    "employer_clarification": _serialize_answer(t_key, rec.employer_clarification),
                    "worker_correction_used": rec.worker_correction_used,
                    "employer_correction_used": rec.employer_correction_used,
                    "rejected_by": rec.rejected_by,
                    "resolution_note": rec.resolution_note,
                }
            )
        comparison_additional_terms = []
        add_resolved_count = 0
        for item in agreement.additional_terms:
            if item.state in (TermState.CONFIRMED, TermState.NOT_AGREED):
                add_resolved_count += 1
            comparison_additional_terms.append(item.to_dict())

        all_resolved = resolved_count == len(TERM_KEYS) and add_resolved_count == len(agreement.additional_terms)
        summary_available = all_resolved or agreement.ended_early
        record_preview = _build_summary_payload(agreement)
        if summary_available:
            summary_payload = record_preview

    return {
        "code": agreement.code,
        "role": role,
        "other_role": other_role,
        "is_demo": agreement.is_demo,
        "language": my_lang,
        "other_language": other_lang,
        "my_consent_accepted": my_consent_accepted,
        "freedom_status": my_freedom,
        "other_joined": other_joined,
        "other_paused": other_freedom == "paused",
        "my_completed": my_completed,
        "other_completed": other_completed,
        "my_answered_count": my_answered_count,
        "total_terms": len(TERM_KEYS),
        "disclosure_allowed": disclosure_allowed,
        "ended_early": agreement.ended_early,
        "ended_by": agreement.ended_by,
        "all_resolved": all_resolved,
        "summary_available": summary_available,
        "created_at": agreement.created_at.isoformat(),
        "expires_at": agreement.expires_at.isoformat(),
        "my_terms": my_terms,
        "my_additional_terms": my_additional_terms,
        "comparison_terms": comparison_terms,
        "comparison_additional_terms": comparison_additional_terms,
        "summary": summary_payload,
        "record_preview": record_preview,
    }


def _storage_status(db: Database) -> tuple[str, bool]:
    mode = getattr(db, "storage_mode", "sqlite")
    if mode == "redis_rest":
        return "redis_rest_persistent", True
    db_path = str(getattr(db, "db_path", ""))
    if db_path.startswith("/tmp"):
        return "vercel_tmp_ephemeral", False
    return "sqlite_local", True


@router.get("/health")
def health(request: Request) -> dict[str, Any]:
    settings = _get_settings(request)
    clock = _get_clock(request)
    db = _get_db(request)
    ai_available = bool(settings.gemini_api_key and settings.gemini_api_key.strip())
    storage_mode, shared_state_persistent = _storage_status(db)
    return {
        "status": "ok",
        "service": "zubaan",
        "ai_available": ai_available,
        "ai_mode": "gemini_configured" if ai_available else "deterministic_fallback",
        "ai_model": settings.gemini_model if ai_available else None,
        "speech_transcribe_available": ai_available,
        "speech_transcribe_model": settings.gemini_transcribe_model if ai_available else None,
        "storage_mode": storage_mode,
        "shared_state_persistent": shared_state_persistent,
        "active_agreements": db.count_agreements(),
        "timestamp": clock.now().isoformat(),
    }


@router.get("/capabilities")
def capabilities(request: Request) -> dict[str, Any]:
    settings = _get_settings(request)
    db = _get_db(request)
    ai_available = bool(settings.gemini_api_key and settings.gemini_api_key.strip())
    storage_mode, shared_state_persistent = _storage_status(db)
    return {
        "ai_available": ai_available,
        "ai_mode": "gemini_configured" if ai_available else "deterministic_fallback",
        "ai_model": settings.gemini_model if ai_available else None,
        "speech_transcribe_available": ai_available,
        "speech_transcribe_model": settings.gemini_transcribe_model if ai_available else None,
        "ai_reason": (
            f"Gemini extraction ({settings.gemini_model}) and speech transcription ({settings.gemini_transcribe_model}) enabled (stateless store=False)."
            if ai_available
            else "GEMINI_API_KEY is not configured. Running in honest deterministic parser fallback mode."
        ),
        "storage_mode": storage_mode,
        "shared_state_persistent": shared_state_persistent,
        "retention_days": settings.zubaan_ttl_days,
        "supported_languages": ["en", "hi"],
        "disclaimer_en": EXACT_DISCLAIMER_EN,
        "disclaimer_hi": EXACT_DISCLAIMER_HI,
    }


@router.get("/questions")
def get_questions(language: Language = "en") -> dict[str, Any]:
    items = []
    for key in TERM_KEYS:
        t_key: TermKey = key  # type: ignore[assignment]
        items.append({"term_key": key, **TERM_QUESTIONS[t_key][language]})
    return {
        "language": language,
        "terms": items,
        "neutral_clarification": NEUTRAL_CLARIFICATION_HI if language == "hi" else NEUTRAL_CLARIFICATION_EN,
        "silence_prompt": SILENCE_CHECK_HI if language == "hi" else SILENCE_CHECK_EN,
        "off_topic_redirect": OFF_TOPIC_REDIRECT_HI if language == "hi" else OFF_TOPIC_REDIRECT_EN,
        "disclaimer": EXACT_DISCLAIMER_HI if language == "hi" else EXACT_DISCLAIMER_EN,
    }


@router.post("/extract", response_model=ExtractionResponse)
def extract_term(payload: ExtractTermRequest, request: Request) -> ExtractionResponse:
    settings = _get_settings(request)
    ai_client = _get_ai_client(request)
    return extract_term_candidate(
        term_key=payload.term_key,
        utterance=payload.utterance,
        language=payload.language,
        attempt=payload.attempt,
        settings=settings,
        ai_client=ai_client,
    )


@router.post("/transcribe", response_model=TranscriptionResponse)
def transcribe_audio(payload: TranscribeAudioRequest, request: Request) -> TranscriptionResponse:
    settings = _get_settings(request)
    transcriber_client = _get_transcriber_client(request)
    return transcribe_audio_ephemeral(
        audio_base64=payload.audio_base64,
        mime_type=payload.mime_type,
        language=payload.language,
        settings=settings,
        transcriber_client=transcriber_client,
    )


@router.post("/interpret-confirmation", response_model=ConfirmationInterpretResponse)
def interpret_confirmation(
    payload: ConfirmationInterpretRequest,
    request: Request,
) -> ConfirmationInterpretResponse:
    settings = _get_settings(request)
    ai_client = _get_ai_client(request)
    return interpret_confirmation_response(
        term_key=payload.term_key,
        utterance=payload.utterance,
        language=payload.language,
        settings=settings,
        ai_client=ai_client,
    )


@router.post("/agreements")
def create_agreement(payload: CreateAgreementRequest, request: Request) -> dict[str, Any]:
    if not payload.consent_accepted:
        raise HTTPException(
            status_code=400,
            detail="Explicit consent is required before creating an agreement.",
        )
    db = _get_db(request)
    agreement, raw_token = db.create_agreement(payload.role, payload.language)
    return {
        "code": agreement.code,
        "role": payload.role,
        "role_token": raw_token,
        "language": payload.language,
        "expires_at": agreement.expires_at.isoformat(),
    }


@router.post("/agreements/join")
def join_agreement(payload: JoinAgreementRequest, request: Request) -> dict[str, Any]:
    limiter = _get_rate_limiter(request)
    client_ip = request.client.host if request.client else "unknown"
    if not limiter.check_and_record(client_ip):
        raise HTTPException(
            status_code=429,
            detail="Too many join attempts. Please wait a minute and try again.",
        )

    if not payload.consent_accepted:
        raise HTTPException(
            status_code=400,
            detail="Explicit consent is required before joining an agreement.",
        )

    db = _get_db(request)
    agreement, raw_token, err = db.join_agreement(payload.code, payload.role, payload.language)
    if err == "role_taken":
        raise HTTPException(status_code=409, detail="This role has already been claimed for this agreement.")
    if err == "not_found" or agreement is None or raw_token is None:
        # Generic error for both wrong and expired codes (prevents enumeration)
        raise HTTPException(status_code=404, detail="Invalid or expired agreement code.")

    return {
        "code": agreement.code,
        "role": payload.role,
        "role_token": raw_token,
        "language": payload.language,
        "expires_at": agreement.expires_at.isoformat(),
    }


@router.post("/agreements/{code}/freedom-check")
def freedom_check(
    code: str,
    payload: FreedomCheckRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    if role == "worker":
        agreement.worker_freedom = payload.status
    else:
        agreement.employer_freedom = payload.status
    db.save_agreement(agreement)
    return {
        "code": agreement.code,
        "role": role,
        "freedom_status": payload.status,
        "requires_delete_confirmation": payload.status == "stopped",
    }


@router.put("/agreements/{code}/language")
def update_language(
    code: str,
    payload: LanguageUpdateRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    if role == "worker":
        agreement.worker_language = payload.language
    else:
        agreement.employer_language = payload.language
    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.get("/agreements/{code}/state")
def get_state(
    code: str,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/terms")
def submit_term(
    code: str,
    payload: SubmitTermRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)

    freedom = agreement.worker_freedom if role == "worker" else agreement.employer_freedom
    if freedom != "free":
        raise HTTPException(
            status_code=403,
            detail="Participant must confirm they can speak freely before submitting terms.",
        )

    role_completed = agreement.worker_completed if role == "worker" else agreement.employer_completed
    term = agreement.terms[payload.term_key]

    try:
        record_collection_answer(
            term=term,
            role=role,
            role_completed=role_completed,
            status=payload.status,
            value=payload.value,
            vague_code=payload.vague_code,
            missing_reason=payload.missing_reason,
            attempts=payload.attempts,
            explicit_confirmed=payload.explicit_confirmed,
        )
    except StateTransitionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/complete-collection")
def complete_collection(
    code: str,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)

    freedom = agreement.worker_freedom if role == "worker" else agreement.employer_freedom
    if freedom != "free":
        raise HTTPException(
            status_code=403,
            detail="Participant must confirm they can speak freely before completing collection.",
        )

    # Fill any skipped/unanswered terms for THIS participant ONLY as missing
    for key in TERM_KEYS:
        t_key: TermKey = key  # type: ignore[assignment]
        rec = agreement.terms[t_key]
        existing = rec.worker_answer if role == "worker" else rec.employer_answer
        if existing is None:
            record_collection_answer(
                term=rec,
                role=role,
                role_completed=False,
                status="missing",
                value=None,
                vague_code=None,
                missing_reason="unanswered_at_completion",
                attempts=0,
                explicit_confirmed=False,
            )

    if role == "worker":
        agreement.worker_completed = True
    else:
        agreement.employer_completed = True

    finalize_collection_and_compare_if_ready(
        agreement.terms,
        agreement.worker_completed,
        agreement.employer_completed,
    )
    finalize_additional_terms_if_ready(
        agreement.additional_terms,
        agreement.worker_completed,
        agreement.employer_completed,
    )
    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/additional-terms")
def add_additional_term(
    code: str,
    payload: SubmitAdditionalTermRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)

    freedom = agreement.worker_freedom if role == "worker" else agreement.employer_freedom
    if freedom != "free":
        raise HTTPException(
            status_code=403,
            detail="Participant must confirm they can speak freely before adding additional terms.",
        )

    role_completed = agreement.worker_completed if role == "worker" else agreement.employer_completed
    if role_completed:
        raise HTTPException(status_code=409, detail="Collection stage is already completed for this participant.")

    if not payload.explicit_confirmed:
        raise HTTPException(
            status_code=400,
            detail="Participant must explicitly confirm the read-back text before saving an additional term.",
        )

    clean_text = " ".join(payload.text.split()).strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Additional term cannot be empty.")

    if len(agreement.additional_terms) >= 10:
        raise HTTPException(status_code=400, detail="Maximum of 10 additional terms allowed per agreement.")

    item = AdditionalTermRecord(
        id=uuid.uuid4().hex[:10],
        added_by=role,
        text_raw=clean_text,
    )
    agreement.additional_terms.append(item)
    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.delete("/agreements/{code}/additional-terms/{item_id}")
def remove_additional_term(
    code: str,
    item_id: str,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    role_completed = agreement.worker_completed if role == "worker" else agreement.employer_completed
    if role_completed:
        raise HTTPException(status_code=409, detail="Cannot delete additional terms after completing collection.")

    before = len(agreement.additional_terms)
    agreement.additional_terms = [
        item for item in agreement.additional_terms if not (item.id == item_id and item.added_by == role)
    ]
    if len(agreement.additional_terms) == before:
        raise HTTPException(status_code=404, detail="Additional term not found for this participant.")
    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/additional-terms/{item_id}/decision")
def decide_additional_term(
    code: str,
    item_id: str,
    payload: AdditionalProposalDecisionRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    if not (agreement.worker_completed and agreement.employer_completed):
        raise HTTPException(status_code=409, detail="Both participants must complete collection first.")
    if agreement.ended_early:
        raise HTTPException(status_code=409, detail="This session was ended early.")

    target = next((it for it in agreement.additional_terms if it.id == item_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail="Additional term not found.")
    try:
        submit_additional_decision(
            item=target,
            role=role,
            proposal_version=payload.proposal_version,
            decision=payload.decision,
        )
    except StateTransitionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/additional-terms/{item_id}/correct")
def correct_additional_term(
    code: str,
    item_id: str,
    payload: AdditionalCorrectionRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    if not (agreement.worker_completed and agreement.employer_completed):
        raise HTTPException(status_code=409, detail="Both participants must complete collection first.")
    if agreement.ended_early:
        raise HTTPException(status_code=409, detail="This session was ended early.")

    target = next((it for it in agreement.additional_terms if it.id == item_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail="Additional term not found.")
    try:
        submit_additional_correction(
            item=target,
            role=role,
            proposal_version=payload.proposal_version,
            action=payload.action,
            proposed_text=payload.proposed_text,
            explicit_confirmed=payload.explicit_confirmed,
        )
    except StateTransitionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/terms/{term_key}/clarify")
def clarify_term(
    code: str,
    term_key: TermKey,
    payload: ClarificationSubmitRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    if not (agreement.worker_completed and agreement.employer_completed):
        raise HTTPException(
            status_code=409,
            detail="Both participants must complete collection before clarification.",
        )
    if agreement.ended_early:
        raise HTTPException(status_code=409, detail="This session was ended early.")

    rec = agreement.terms[term_key]
    try:
        submit_clarification_proposal(
            term=rec,
            role=role,
            action=payload.action,
            value=payload.value,
            explicit_confirmed=payload.explicit_confirmed,
        )
    except StateTransitionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/terms/{term_key}/decision")
def decide_proposal(
    code: str,
    term_key: TermKey,
    payload: ProposalDecisionRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    if not (agreement.worker_completed and agreement.employer_completed):
        raise HTTPException(
            status_code=409,
            detail="Both participants must complete collection before confirming proposals.",
        )
    if agreement.ended_early:
        raise HTTPException(status_code=409, detail="This session was ended early.")

    rec = agreement.terms[term_key]
    try:
        submit_proposal_decision(
            term=rec,
            role=role,
            proposal_version=payload.proposal_version,
            decision=payload.decision,
        )
    except StateTransitionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/terms/{term_key}/correct")
def correct_proposal(
    code: str,
    term_key: TermKey,
    payload: CorrectionSubmitRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    if not (agreement.worker_completed and agreement.employer_completed):
        raise HTTPException(
            status_code=409,
            detail="Both participants must complete collection before correcting proposals.",
        )
    if agreement.ended_early:
        raise HTTPException(status_code=409, detail="This session was ended early.")

    rec = agreement.terms[term_key]
    try:
        submit_correction_proposal(
            term=rec,
            role=role,
            proposal_version=payload.proposal_version,
            action=payload.action,
            value=payload.value,
            explicit_confirmed=payload.explicit_confirmed,
        )
    except StateTransitionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.post("/agreements/{code}/end-early")
def end_early(
    code: str,
    payload: EndEarlyRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    if not payload.confirm_end_early:
        raise HTTPException(status_code=400, detail="Explicit confirmation is required to end early.")
    db = _get_db(request)
    agreement, role = _require_auth(code, db, token)
    if not (agreement.worker_completed and agreement.employer_completed):
        raise HTTPException(
            status_code=409,
            detail="Summary cannot be opened before both participants finish collection. Use Pause or Stop & Delete instead.",
        )

    agreement.ended_early = True
    agreement.ended_by = role
    for key in TERM_KEYS:
        t_key: TermKey = key  # type: ignore[assignment]
        rec = agreement.terms[t_key]
        if rec.state not in (TermState.CONFIRMED, TermState.NOT_AGREED):
            rec.state = TermState.NOT_AGREED
            rec.resolution_note = "ended_early_unresolved"
    for add_item in agreement.additional_terms:
        if add_item.state not in (TermState.CONFIRMED, TermState.NOT_AGREED):
            add_item.state = TermState.NOT_AGREED
            add_item.resolution_note = "ended_early_unresolved"
    db.save_agreement(agreement)
    return _build_state_response(agreement, role)


@router.delete("/agreements/{code}")
def delete_agreement(
    code: str,
    payload: DeleteAgreementRequest,
    request: Request,
    token: str = Depends(_extract_bearer_token),
) -> dict[str, Any]:
    if not payload.confirm_delete:
        raise HTTPException(status_code=400, detail="Explicit confirmation is required before deleting an agreement.")
    db = _get_db(request)
    agreement, _role = _require_auth(code, db, token)
    db.delete_agreement(agreement.code)
    return {"deleted": True, "code": code}


@router.post("/demo/start")
def start_demo(payload: DemoLoadRequest, request: Request) -> dict[str, Any]:
    db = _get_db(request)
    return create_demo_session(
        db,
        scenario=payload.scenario,
        worker_language=payload.worker_language,
        employer_language=payload.employer_language,
    )
