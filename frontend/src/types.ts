export type Role = "worker" | "employer";
export type Language = "en" | "hi";
export type FreedomStatus = "pending" | "free" | "paused" | "stopped";

export type TermKey =
  | "salary"
  | "hours"
  | "weekly_off"
  | "paid_leave"
  | "duties"
  | "advance"
  | "notice_period";

export type ComparisonStatus = "MATCH" | "MISMATCH" | "VAGUE" | "MISSING";
export type TermState =
  | "COLLECTING"
  | "MATCH"
  | "MISMATCH"
  | "VAGUE"
  | "MISSING"
  | "PROPOSED"
  | "AWAITING_CORRECTION"
  | "CONFIRMED"
  | "NOT_AGREED";

export interface Capabilities {
  ai_available: boolean;
  ai_mode: string;
  ai_model: string | null;
  speech_transcribe_available?: boolean;
  speech_transcribe_model?: string | null;
  ai_reason: string;
  retention_days: number;
  supported_languages: Language[];
  disclaimer_en: string;
  disclaimer_hi: string;
}

export interface TranscriptionResponse {
  transcript: string;
  source: "gemini_transcribe" | "unavailable" | "error";
  ai_available: boolean;
  error_kind:
    | "unavailable"
    | "timeout"
    | "quota"
    | "auth"
    | "invalid_audio"
    | "empty_speech"
    | "network"
    | null;
  note: string | null;
}

export interface ConfirmationInterpretResponse {
  intent: "affirm" | "reject" | "correction" | "repeat" | "unclear";
  corrected_utterance: string | null;
  source: "deterministic_fallback" | "gemini_assisted";
  ai_available: boolean;
  note: string | null;
}

export interface PrivateAdditionalTermItem {
  id: string;
  added_by: Role;
  text: string;
  state: TermState;
}

export interface AdditionalComparisonRow {
  id: string;
  added_by: Role;
  text_raw: string;
  state: TermState;
  proposal_version: number;
  proposed_text: string | null;
  proposed_by: Role | null;
  worker_decision: "yes" | "no" | null;
  employer_decision: "yes" | "no" | null;
  worker_correction_used: boolean;
  employer_correction_used: boolean;
  rejected_by: Role | null;
  resolution_note: string | null;
}

export interface AdditionalSummaryItem {
  id: string;
  added_by: Role;
  proposed_by: Role | null;
  text: string;
  original_text: string;
  summary_status: "CONFIRMED" | "NOT_AGREED" | "UNRESOLVED";
  resolution_note: string | null;
}

export interface QuestionItem {
  term_key: TermKey;
  title: string;
  prompt: string;
  hint: string;
}

export interface QuestionsBundle {
  language: Language;
  terms: QuestionItem[];
  neutral_clarification: string;
  silence_prompt: string;
  off_topic_redirect: string;
  disclaimer: string;
}

export interface ExtractionResponse {
  term_key: TermKey;
  classification: "concrete" | "vague" | "uncertain" | "off_topic" | "conflict";
  candidate_value: Record<string, unknown> | null;
  display_en: string;
  display_hi: string;
  readback_en: string;
  readback_hi: string;
  requires_explicit_zero_confirm: boolean;
  normalization_note_en: string | null;
  normalization_note_hi: string | null;
  conflict_details: Record<string, unknown> | null;
  extraction_source: "deterministic_fallback" | "gemini_assisted" | "conflict_check";
  ai_available: boolean;
  ai_note: string | null;
  validation_errors: string[];
}

export interface SerializedAnswer {
  status: "concrete" | "vague" | "missing";
  value: Record<string, unknown> | null;
  vague_code: string | null;
  missing_reason: string | null;
  attempts: number;
  display_en: string;
  display_hi: string;
}

export interface ComparisonTermRow {
  term_key: TermKey;
  title_en: string;
  title_hi: string;
  comparison_status: ComparisonStatus | null;
  state: TermState;
  proposal_version: number;
  proposed_value: Record<string, unknown> | null;
  proposed_display_en: string | null;
  proposed_display_hi: string | null;
  proposed_by: string | null;
  worker_answer: SerializedAnswer | null;
  employer_answer: SerializedAnswer | null;
  worker_decision: "yes" | "no" | null;
  employer_decision: "yes" | "no" | null;
  worker_clarification: SerializedAnswer | null;
  employer_clarification: SerializedAnswer | null;
  worker_correction_used: boolean;
  employer_correction_used: boolean;
  rejected_by: Role | null;
  resolution_note: string | null;
}

export interface SummaryTermItem {
  term_key: TermKey;
  title_en: string;
  title_hi: string;
  summary_status: "CONFIRMED" | "NOT_AGREED" | "UNRESOLVED";
  comparison_status: ComparisonStatus | null;
  confirmed_value: Record<string, unknown> | null;
  display_en: string;
  display_hi: string;
  worker_display_en: string;
  worker_display_hi: string;
  employer_display_en: string;
  employer_display_hi: string;
  normalization_note_en: string | null;
  normalization_note_hi: string | null;
  resolution_note: string | null;
}

export interface SummaryPayload {
  agreement_code: string;
  date_iso: string;
  created_at: string;
  expires_at: string;
  is_demo: boolean;
  ended_early: boolean;
  is_complete: boolean;
  disclaimer_en: string;
  disclaimer_hi: string;
  counts: {
    confirmed: number;
    not_agreed: number;
    unresolved: number;
  };
  terms: SummaryTermItem[];
  additional_terms?: AdditionalSummaryItem[];
}

export interface AgreementState {
  code: string;
  role: Role;
  other_role: Role;
  is_demo: boolean;
  language: Language;
  other_language: Language;
  my_consent_accepted?: boolean;
  freedom_status: FreedomStatus;
  other_joined: boolean;
  other_paused: boolean;
  my_completed: boolean;
  other_completed: boolean;
  my_answered_count: number;
  total_terms: number;
  disclosure_allowed: boolean;
  ended_early: boolean;
  ended_by: Role | null;
  all_resolved: boolean;
  summary_available: boolean;
  created_at: string;
  expires_at: string;
  my_terms: Record<TermKey, SerializedAnswer | null>;
  my_additional_terms?: PrivateAdditionalTermItem[];
  comparison_terms: ComparisonTermRow[] | null;
  comparison_additional_terms?: AdditionalComparisonRow[] | null;
  summary: SummaryPayload | null;
  record_preview?: SummaryPayload | null;
}

export interface SessionCredentials {
  code: string;
  role: Role;
  roleToken: string;
  language: Language;
  isDemo?: boolean;
}
