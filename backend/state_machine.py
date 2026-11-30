from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from backend.models import (
    ComparisonStatus,
    Role,
    TERM_KEYS,
    TermAnswer,
    TermKey,
    TermState,
)
from backend.normalizer import are_concrete_values_equal, compare_terms, normalize_term_value


class StateTransitionError(Exception):
    """Raised when an invalid or unauthorized state transition is attempted."""

    def __init__(self, message: str, status_code: int = 409) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass
class TermRecord:
    term_key: TermKey
    worker_answer: TermAnswer | None = None
    employer_answer: TermAnswer | None = None
    comparison_status: ComparisonStatus | None = None
    state: TermState = TermState.COLLECTING
    proposal_version: int = 0
    proposed_value: dict[str, Any] | None = None
    proposed_by: str | None = None
    worker_decision: str | None = None  # "yes" | "no" | None
    employer_decision: str | None = None  # "yes" | "no" | None
    worker_clarification: TermAnswer | None = None
    employer_clarification: TermAnswer | None = None
    worker_correction_used: bool = False
    employer_correction_used: bool = False
    rejected_by: Role | None = None
    resolution_note: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "term_key": self.term_key,
            "worker_answer": self.worker_answer.model_dump() if self.worker_answer else None,
            "employer_answer": self.employer_answer.model_dump() if self.employer_answer else None,
            "comparison_status": self.comparison_status.value if self.comparison_status else None,
            "state": self.state.value,
            "proposal_version": self.proposal_version,
            "proposed_value": self.proposed_value,
            "proposed_by": self.proposed_by,
            "worker_decision": self.worker_decision,
            "employer_decision": self.employer_decision,
            "worker_clarification": self.worker_clarification.model_dump() if self.worker_clarification else None,
            "employer_clarification": self.employer_clarification.model_dump() if self.employer_clarification else None,
            "worker_correction_used": self.worker_correction_used,
            "employer_correction_used": self.employer_correction_used,
            "rejected_by": self.rejected_by,
            "resolution_note": self.resolution_note,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "TermRecord":
        return cls(
            term_key=data["term_key"],
            worker_answer=TermAnswer.model_validate(data["worker_answer"]) if data.get("worker_answer") else None,
            employer_answer=TermAnswer.model_validate(data["employer_answer"]) if data.get("employer_answer") else None,
            comparison_status=ComparisonStatus(data["comparison_status"]) if data.get("comparison_status") else None,
            state=TermState(data["state"]),
            proposal_version=int(data.get("proposal_version", 0)),
            proposed_value=data.get("proposed_value"),
            proposed_by=data.get("proposed_by"),
            worker_decision=data.get("worker_decision"),
            employer_decision=data.get("employer_decision"),
            worker_clarification=TermAnswer.model_validate(data["worker_clarification"]) if data.get("worker_clarification") else None,
            employer_clarification=TermAnswer.model_validate(data["employer_clarification"]) if data.get("employer_clarification") else None,
            worker_correction_used=bool(data.get("worker_correction_used", False)),
            employer_correction_used=bool(data.get("employer_correction_used", False)),
            rejected_by=data.get("rejected_by"),
            resolution_note=data.get("resolution_note"),
        )


def _validate_concrete_proposal_value(term_key: TermKey, value: dict[str, Any] | None, explicit_confirmed: bool) -> dict[str, Any]:
    if not explicit_confirmed:
        raise StateTransitionError("Explicit confirmation is required before saving a concrete term.", status_code=400)
    if value is None:
        raise StateTransitionError("Concrete term requires a structured value.", status_code=400)
    try:
        norm = normalize_term_value(term_key, value)
    except Exception as exc:
        raise StateTransitionError(f"Invalid structured value for {term_key}: {exc}", status_code=400) from exc

    if term_key == "advance" and norm["amount_inr"] > 0 and norm["repayment_method"] == "unspecified":
        raise StateTransitionError(
            "For a non-zero advance proposal, repayment method must be specified (monthly deduction or lump sum).",
            status_code=400,
        )
    return norm


def record_collection_answer(
    term: TermRecord,
    role: Role,
    role_completed: bool,
    status: str,
    value: dict[str, Any] | None,
    vague_code: str | None,
    missing_reason: str | None,
    attempts: int,
    explicit_confirmed: bool,
) -> TermRecord:
    if role_completed:
        raise StateTransitionError("Collection stage is already completed for this participant.", status_code=409)
    if term.state != TermState.COLLECTING:
        raise StateTransitionError("Term is no longer in the collection stage.", status_code=409)

    if status == "concrete":
        if not explicit_confirmed:
            raise StateTransitionError("Participant must explicitly confirm the read-back value before saving.", status_code=400)
        if value is None:
            raise StateTransitionError("Concrete answer requires a structured value.", status_code=400)
        try:
            norm = normalize_term_value(term.term_key, value)
        except Exception as exc:
            raise StateTransitionError(f"Invalid value for {term.term_key}: {exc}", status_code=400) from exc
        answer = TermAnswer(status="concrete", value=norm, attempts=attempts)
    elif status == "vague":
        answer = TermAnswer(status="vague", value=None, vague_code=vague_code or "ambiguous", attempts=attempts)
    else:
        answer = TermAnswer(status="missing", value=None, missing_reason=missing_reason or "unresolved", attempts=attempts)

    if role == "worker":
        term.worker_answer = answer
    else:
        term.employer_answer = answer
    return term


def finalize_collection_and_compare_if_ready(
    terms: dict[TermKey, TermRecord],
    worker_completed: bool,
    employer_completed: bool,
) -> dict[TermKey, TermRecord]:
    """Compare all 7 terms ONLY when both participants have finished collection."""
    if not (worker_completed and employer_completed):
        return terms

    for key in TERM_KEYS:
        t_key: TermKey = key  # type: ignore[assignment]
        term = terms[t_key]
        if term.state != TermState.COLLECTING:
            continue
        comp = compare_terms(t_key, term.worker_answer, term.employer_answer)
        term.comparison_status = comp
        if comp == ComparisonStatus.MATCH and term.worker_answer and term.worker_answer.value is not None:
            norm = normalize_term_value(t_key, term.worker_answer.value)
            term.state = TermState.PROPOSED
            term.proposal_version = 1
            term.proposed_value = norm
            term.proposed_by = "system_match"
            term.worker_decision = None
            term.employer_decision = None
        else:
            term.state = TermState(comp.value)
    return terms


def submit_clarification_proposal(
    term: TermRecord,
    role: Role,
    action: str,
    value: dict[str, Any] | None,
    explicit_confirmed: bool,
) -> TermRecord:
    if term.state not in (TermState.MISMATCH, TermState.VAGUE, TermState.MISSING):
        raise StateTransitionError(
            f"Clarification is only allowed for MISMATCH, VAGUE, or MISSING terms (current: {term.state.value}).",
            status_code=409,
        )

    if action == "not_agreed":
        term.state = TermState.NOT_AGREED
        term.resolution_note = f"{role}_marked_not_agreed"
        return term

    norm = _validate_concrete_proposal_value(term.term_key, value, explicit_confirmed)
    prop = TermAnswer(status="concrete", value=norm, attempts=1)
    if role == "worker":
        term.worker_clarification = prop
    else:
        term.employer_clarification = prop

    if term.worker_clarification and term.employer_clarification:
        w_val = term.worker_clarification.value or {}
        e_val = term.employer_clarification.value or {}
        if are_concrete_values_equal(term.term_key, w_val, e_val):
            term.proposal_version += 1
            term.proposed_value = normalize_term_value(term.term_key, w_val)
            term.proposed_by = "clarification"
            term.worker_decision = None
            term.employer_decision = None
            term.worker_correction_used = False
            term.employer_correction_used = False
            term.rejected_by = None
            term.state = TermState.PROPOSED
        else:
            term.state = TermState.NOT_AGREED
            term.resolution_note = "clarification_diverged"
    return term


def submit_proposal_decision(
    term: TermRecord,
    role: Role,
    proposal_version: int,
    decision: str,
) -> TermRecord:
    if term.state == TermState.CONFIRMED:
        raise StateTransitionError("Confirmed terms cannot be modified or re-decided directly.", status_code=409)
    if term.state != TermState.PROPOSED:
        raise StateTransitionError(
            f"Proposal decision is only allowed when state is PROPOSED (current: {term.state.value}).",
            status_code=409,
        )
    if proposal_version != term.proposal_version:
        raise StateTransitionError(
            f"Stale proposal version {proposal_version}; current version is {term.proposal_version}.",
            status_code=409,
        )

    if decision == "yes":
        if role == "worker":
            term.worker_decision = "yes"
        else:
            term.employer_decision = "yes"

        if term.worker_decision == "yes" and term.employer_decision == "yes":
            term.state = TermState.CONFIRMED
            term.resolution_note = "mutually_confirmed"
        return term

    # Rejection ("no")
    if role == "worker":
        term.worker_decision = "no"
    else:
        term.employer_decision = "no"
    term.rejected_by = role

    if term.worker_correction_used and term.employer_correction_used:
        term.state = TermState.NOT_AGREED
        term.resolution_note = "correction_attempts_exhausted"
    else:
        term.state = TermState.AWAITING_CORRECTION
    return term


def submit_correction_proposal(
    term: TermRecord,
    role: Role,
    proposal_version: int,
    action: str,
    value: dict[str, Any] | None,
    explicit_confirmed: bool,
) -> TermRecord:
    if term.state != TermState.AWAITING_CORRECTION:
        raise StateTransitionError(
            f"Correction is only allowed when state is AWAITING_CORRECTION (current: {term.state.value}).",
            status_code=409,
        )
    if proposal_version != term.proposal_version:
        raise StateTransitionError(
            f"Stale proposal version {proposal_version}; current version is {term.proposal_version}.",
            status_code=409,
        )

    if action == "not_agreed":
        term.state = TermState.NOT_AGREED
        term.resolution_note = f"{role}_declined_correction"
        return term

    already_used = term.worker_correction_used if role == "worker" else term.employer_correction_used
    if already_used:
        raise StateTransitionError(
            "This participant has already used their one correction attempt for this proposal cycle.",
            status_code=409,
        )

    norm = _validate_concrete_proposal_value(term.term_key, value, explicit_confirmed)
    if role == "worker":
        term.worker_correction_used = True
    else:
        term.employer_correction_used = True

    # New proposal version invalidates all prior confirmation decisions;
    # BOTH the proposing participant and the other participant must explicitly confirm.
    term.proposal_version += 1
    term.proposed_value = norm
    term.proposed_by = role
    term.worker_decision = None
    term.employer_decision = None
    term.rejected_by = None
    term.state = TermState.PROPOSED
    return term


def revise_proposal_version(term: TermRecord, role: Role, new_value: dict[str, Any], explicit_confirmed: bool) -> TermRecord:
    """Explicitly revise a proposal (including invalidating prior confirmations on a new version)."""
    norm = _validate_concrete_proposal_value(term.term_key, new_value, explicit_confirmed)
    term.proposal_version += 1
    term.proposed_value = norm
    term.proposed_by = role
    term.worker_decision = None
    term.employer_decision = None
    term.rejected_by = None
    term.state = TermState.PROPOSED
    term.resolution_note = "revised_new_version"
    return term


@dataclass
class AdditionalTermRecord:
    id: str
    added_by: Role
    text_raw: str
    state: TermState = TermState.COLLECTING
    proposal_version: int = 0
    proposed_text: str | None = None
    proposed_by: str | None = None
    worker_decision: str | None = None
    employer_decision: str | None = None
    worker_correction_used: bool = False
    employer_correction_used: bool = False
    rejected_by: Role | None = None
    resolution_note: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "added_by": self.added_by,
            "text_raw": self.text_raw,
            "state": self.state.value,
            "proposal_version": self.proposal_version,
            "proposed_text": self.proposed_text,
            "proposed_by": self.proposed_by,
            "worker_decision": self.worker_decision,
            "employer_decision": self.employer_decision,
            "worker_correction_used": self.worker_correction_used,
            "employer_correction_used": self.employer_correction_used,
            "rejected_by": self.rejected_by,
            "resolution_note": self.resolution_note,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AdditionalTermRecord":
        return cls(
            id=str(data["id"]),
            added_by=data["added_by"],
            text_raw=str(data["text_raw"]),
            state=TermState(data.get("state", TermState.COLLECTING.value)),
            proposal_version=int(data.get("proposal_version", 0)),
            proposed_text=data.get("proposed_text"),
            proposed_by=data.get("proposed_by"),
            worker_decision=data.get("worker_decision"),
            employer_decision=data.get("employer_decision"),
            worker_correction_used=bool(data.get("worker_correction_used", False)),
            employer_correction_used=bool(data.get("employer_correction_used", False)),
            rejected_by=data.get("rejected_by"),
            resolution_note=data.get("resolution_note"),
        )


def finalize_additional_terms_if_ready(
    additional_terms: list[AdditionalTermRecord],
    worker_completed: bool,
    employer_completed: bool,
) -> list[AdditionalTermRecord]:
    if not (worker_completed and employer_completed):
        return additional_terms
    for item in additional_terms:
        if item.state == TermState.COLLECTING:
            item.state = TermState.PROPOSED
            item.proposal_version = 1
            item.proposed_text = item.text_raw
            item.proposed_by = item.added_by
            item.worker_decision = None
            item.employer_decision = None
    return additional_terms


def submit_additional_decision(
    item: AdditionalTermRecord,
    role: Role,
    proposal_version: int,
    decision: str,
) -> AdditionalTermRecord:
    if item.state == TermState.CONFIRMED:
        raise StateTransitionError("Confirmed additional term cannot be modified.", status_code=409)
    if item.state != TermState.PROPOSED:
        raise StateTransitionError(
            f"Proposal decision requires PROPOSED state (current: {item.state.value}).",
            status_code=409,
        )
    if proposal_version != item.proposal_version:
        raise StateTransitionError(
            f"Stale proposal version {proposal_version}; current version is {item.proposal_version}.",
            status_code=409,
        )
    if decision == "yes":
        if role == "worker":
            item.worker_decision = "yes"
        else:
            item.employer_decision = "yes"
        if item.worker_decision == "yes" and item.employer_decision == "yes":
            item.state = TermState.CONFIRMED
            item.resolution_note = "mutually_confirmed"
        return item

    if role == "worker":
        item.worker_decision = "no"
    else:
        item.employer_decision = "no"
    item.rejected_by = role
    if item.worker_correction_used and item.employer_correction_used:
        item.state = TermState.NOT_AGREED
        item.resolution_note = "correction_attempts_exhausted"
    else:
        item.state = TermState.AWAITING_CORRECTION
    return item


def submit_additional_correction(
    item: AdditionalTermRecord,
    role: Role,
    proposal_version: int,
    action: str,
    proposed_text: str | None,
    explicit_confirmed: bool,
) -> AdditionalTermRecord:
    if item.state != TermState.AWAITING_CORRECTION:
        raise StateTransitionError(
            f"Correction requires AWAITING_CORRECTION state (current: {item.state.value}).",
            status_code=409,
        )
    if proposal_version != item.proposal_version:
        raise StateTransitionError(
            f"Stale proposal version {proposal_version}; current version is {item.proposal_version}.",
            status_code=409,
        )
    if action == "not_agreed":
        item.state = TermState.NOT_AGREED
        item.resolution_note = f"{role}_declined_correction"
        return item

    already_used = item.worker_correction_used if role == "worker" else item.employer_correction_used
    if already_used:
        raise StateTransitionError("Correction attempt already used by this participant.", status_code=409)
    if not explicit_confirmed:
        raise StateTransitionError("Explicit confirmation is required for corrected text.", status_code=400)
    clean_text = (proposed_text or "").strip()
    if not clean_text:
        raise StateTransitionError("Corrected additional term cannot be empty.", status_code=400)

    if role == "worker":
        item.worker_correction_used = True
    else:
        item.employer_correction_used = True

    item.proposal_version += 1
    item.proposed_text = clean_text
    item.proposed_by = role
    item.worker_decision = None
    item.employer_decision = None
    item.rejected_by = None
    item.state = TermState.PROPOSED
    return item
    return term
