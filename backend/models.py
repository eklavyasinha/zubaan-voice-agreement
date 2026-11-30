from __future__ import annotations

from enum import Enum
from typing import Any, Literal
from pydantic import BaseModel, Field, model_validator


Role = Literal["worker", "employer"]
Language = Literal["en", "hi"]
FreedomStatus = Literal["pending", "free", "paused", "stopped"]

TERM_KEYS: tuple[str, ...] = (
    "salary",
    "hours",
    "weekly_off",
    "paid_leave",
    "duties",
    "advance",
    "notice_period",
)

TermKey = Literal[
    "salary",
    "hours",
    "weekly_off",
    "paid_leave",
    "duties",
    "advance",
    "notice_period",
]

Weekday = Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
WEEKDAY_ORDER: tuple[Weekday, ...] = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")

DutyCategory = Literal["cooking", "sweeping", "mopping", "utensils", "laundry", "other"]
DUTY_ORDER: tuple[DutyCategory, ...] = ("cooking", "sweeping", "mopping", "utensils", "laundry", "other")

RepaymentMethod = Literal["none", "monthly_deduction", "lump_sum", "unspecified"]


class ComparisonStatus(str, Enum):
    MATCH = "MATCH"
    MISMATCH = "MISMATCH"
    VAGUE = "VAGUE"
    MISSING = "MISSING"


class TermState(str, Enum):
    COLLECTING = "COLLECTING"
    MATCH = "MATCH"
    MISMATCH = "MISMATCH"
    VAGUE = "VAGUE"
    MISSING = "MISSING"
    PROPOSED = "PROPOSED"
    AWAITING_CORRECTION = "AWAITING_CORRECTION"
    CONFIRMED = "CONFIRMED"
    NOT_AGREED = "NOT_AGREED"


class SalaryValue(BaseModel):
    amount_inr: int = Field(ge=0, le=1_000_000)
    explicit_zero: bool = False


class HoursValue(BaseModel):
    daily_hours: float = Field(ge=0.5, le=24.0)


class WeeklyOffValue(BaseModel):
    no_weekly_off: bool = False
    days: list[Weekday] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_days(self) -> "WeeklyOffValue":
        if self.no_weekly_off:
            self.days = []
        elif not self.days:
            raise ValueError("Weekly off must include at least one day or no_weekly_off=True")
        return self


class PaidLeaveValue(BaseModel):
    days_per_month: int = Field(ge=0, le=31)


class DutiesValue(BaseModel):
    categories: list[DutyCategory] = Field(min_length=1)
    other_text: str | None = None

    @model_validator(mode="after")
    def validate_other(self) -> "DutiesValue":
        if "other" in self.categories and (not self.other_text or not self.other_text.strip()):
            raise ValueError("other_text is required when 'other' duty category is selected")
        if "other" not in self.categories:
            self.other_text = None
        return self


class AdvanceValue(BaseModel):
    amount_inr: int = Field(ge=0, le=1_000_000)
    repayment_method: RepaymentMethod
    deduction_amount_inr: int | None = Field(default=None, ge=0, le=1_000_000)
    repayment_duration_months: int | None = Field(default=None, ge=1, le=120)

    @model_validator(mode="after")
    def validate_advance(self) -> "AdvanceValue":
        if self.amount_inr == 0:
            self.repayment_method = "none"
            self.deduction_amount_inr = None
            self.repayment_duration_months = None
        elif self.repayment_method == "none":
            raise ValueError("Non-zero advance cannot have repayment_method='none'")
        return self


class NoticePeriodValue(BaseModel):
    days: int = Field(ge=0, le=365)
    normalized_from_months: bool = False
    original_months: float | None = Field(default=None, gt=0, le=12.5)


class TermAnswer(BaseModel):
    status: Literal["concrete", "vague", "missing"]
    value: dict[str, Any] | None = None
    vague_code: str | None = None
    missing_reason: str | None = None
    attempts: int = Field(default=1, ge=0, le=10)


class CreateAgreementRequest(BaseModel):
    role: Role
    language: Language
    consent_accepted: bool


class JoinAgreementRequest(BaseModel):
    code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")
    role: Role
    language: Language
    consent_accepted: bool


class FreedomCheckRequest(BaseModel):
    status: Literal["free", "paused", "stopped"]


class LanguageUpdateRequest(BaseModel):
    language: Language


class ExtractTermRequest(BaseModel):
    term_key: TermKey
    utterance: str = Field(min_length=1, max_length=600)
    language: Language = "en"
    attempt: int = Field(default=1, ge=1, le=5)


class TranscribeAudioRequest(BaseModel):
    audio_base64: str = Field(min_length=8, max_length=6_200_000)
    mime_type: str = Field(min_length=5, max_length=64)
    language: Language = "en"


class TranscriptionResponse(BaseModel):
    transcript: str = ""
    source: Literal["gemini_transcribe", "unavailable", "error"]
    ai_available: bool
    error_kind: Literal[
        "unavailable",
        "timeout",
        "quota",
        "auth",
        "invalid_audio",
        "empty_speech",
        "network",
    ] | None = None
    note: str | None = None


class ExtractionResponse(BaseModel):
    term_key: TermKey
    classification: Literal["concrete", "vague", "uncertain", "off_topic", "conflict"]
    candidate_value: dict[str, Any] | None = None
    display_en: str = ""
    display_hi: str = ""
    readback_en: str = ""
    readback_hi: str = ""
    requires_explicit_zero_confirm: bool = False
    normalization_note_en: str | None = None
    normalization_note_hi: str | None = None
    conflict_details: dict[str, Any] | None = None
    extraction_source: Literal["deterministic_fallback", "gemini_assisted", "conflict_check"]
    ai_available: bool
    ai_note: str | None = None
    validation_errors: list[str] = Field(default_factory=list)


class SubmitTermRequest(BaseModel):
    term_key: TermKey
    status: Literal["concrete", "vague", "missing"]
    value: dict[str, Any] | None = None
    vague_code: str | None = None
    missing_reason: str | None = None
    attempts: int = Field(default=1, ge=0, le=10)
    explicit_confirmed: bool = False


class ClarificationSubmitRequest(BaseModel):
    action: Literal["propose", "not_agreed"]
    value: dict[str, Any] | None = None
    explicit_confirmed: bool = False


class ProposalDecisionRequest(BaseModel):
    proposal_version: int = Field(ge=1)
    decision: Literal["yes", "no"]


class CorrectionSubmitRequest(BaseModel):
    proposal_version: int = Field(ge=1)
    action: Literal["propose", "not_agreed"]
    value: dict[str, Any] | None = None
    explicit_confirmed: bool = False


class DeleteAgreementRequest(BaseModel):
    confirm_delete: bool


class EndEarlyRequest(BaseModel):
    confirm_end_early: bool


class DemoLoadRequest(BaseModel):
    scenario: Literal["balanced_mix", "all_match", "disagreement"] = "balanced_mix"
    worker_language: Language = "hi"
    employer_language: Language = "en"


class ConfirmationInterpretRequest(BaseModel):
    term_key: TermKey | Literal["additional"]
    utterance: str = Field(min_length=1, max_length=600)
    language: Language = "en"


class ConfirmationInterpretResponse(BaseModel):
    intent: Literal["affirm", "reject", "correction", "repeat", "unclear"]
    corrected_utterance: str | None = None
    source: Literal["deterministic_fallback", "gemini_assisted"]
    ai_available: bool
    note: str | None = None


class SubmitAdditionalTermRequest(BaseModel):
    text: str = Field(min_length=1, max_length=320)
    language: Language = "en"
    explicit_confirmed: bool = False


class AdditionalProposalDecisionRequest(BaseModel):
    proposal_version: int = Field(ge=1)
    decision: Literal["yes", "no"]


class AdditionalCorrectionRequest(BaseModel):
    proposal_version: int = Field(ge=1)
    action: Literal["propose", "not_agreed"]
    proposed_text: str | None = Field(default=None, max_length=320)
    explicit_confirmed: bool = False
