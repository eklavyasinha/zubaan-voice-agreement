import type {
  AgreementState,
  Capabilities,
  ConfirmationInterpretResponse,
  ExtractionResponse,
  Language,
  QuestionsBundle,
  Role,
  TermKey,
  TranscriptionResponse,
} from "./types";

export class ApiError extends Error {
  status: number;
  isNetworkError: boolean;
  constructor(status: number, message: string, isNetworkError = false) {
    super(message);
    this.status = status;
    this.isNetworkError = isNetworkError;
  }
}

async function requestJson<T>(url: string, options: RequestInit = {}, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  let resp: Response;
  try {
    resp = await fetch(url, { ...options, headers });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network error";
    throw new ApiError(0, `Unable to reach Zubaan server (${msg}). Make sure the backend is running on port 8000.`, true);
  }

  const rawText = await resp.text();
  let data: unknown = null;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      if (!resp.ok) {
        throw new ApiError(resp.status, `Server error (${resp.status}): unexpected response format.`);
      }
      throw new ApiError(resp.status, "Unexpected non-JSON response from server.");
    }
  }

  if (!resp.ok) {
    const errObj = data as { detail?: unknown; message?: unknown } | null;
    const detail =
      typeof errObj?.detail === "string"
        ? errObj.detail
        : typeof errObj?.message === "string"
        ? errObj.message
        : `Request failed (${resp.status})`;
    throw new ApiError(resp.status, detail);
  }

  if (data === null || typeof data !== "object") {
    throw new ApiError(resp.status, "Server returned an empty or invalid JSON payload.");
  }
  return data as T;
}

export const api = {
  getCapabilities(): Promise<Capabilities> {
    return requestJson<Capabilities>("/api/capabilities");
  },

  getQuestions(language: Language): Promise<QuestionsBundle> {
    return requestJson<QuestionsBundle>(`/api/questions?language=${language}`);
  },

  extractTerm(termKey: TermKey, utterance: string, language: Language, attempt: number): Promise<ExtractionResponse> {
    return requestJson<ExtractionResponse>("/api/extract", {
      method: "POST",
      body: JSON.stringify({ term_key: termKey, utterance, language, attempt }),
    });
  },

  transcribeAudio(audioBase64: string, mimeType: string, language: Language): Promise<TranscriptionResponse> {
    return requestJson<TranscriptionResponse>("/api/transcribe", {
      method: "POST",
      body: JSON.stringify({ audio_base64: audioBase64, mime_type: mimeType, language }),
    });
  },

  interpretConfirmation(
    termKey: TermKey | "additional",
    utterance: string,
    language: Language,
  ): Promise<ConfirmationInterpretResponse> {
    return requestJson<ConfirmationInterpretResponse>("/api/interpret-confirmation", {
      method: "POST",
      body: JSON.stringify({ term_key: termKey, utterance, language }),
    });
  },

  createAgreement(role: Role, language: Language, consentAccepted: boolean) {
    return requestJson<{ code: string; role: Role; role_token: string; language: Language; expires_at: string }>(
      "/api/agreements",
      {
        method: "POST",
        body: JSON.stringify({ role, language, consent_accepted: consentAccepted }),
      },
    );
  },

  joinAgreement(code: string, role: Role, language: Language, consentAccepted: boolean) {
    return requestJson<{ code: string; role: Role; role_token: string; language: Language; expires_at: string }>(
      "/api/agreements/join",
      {
        method: "POST",
        body: JSON.stringify({ code, role, language, consent_accepted: consentAccepted }),
      },
    );
  },

  freedomCheck(code: string, token: string, status: "free" | "paused" | "stopped") {
    return requestJson<{ code: string; role: Role; freedom_status: string; requires_delete_confirmation: boolean }>(
      `/api/agreements/${code}/freedom-check`,
      { method: "POST", body: JSON.stringify({ status }) },
      token,
    );
  },

  updateLanguage(code: string, token: string, language: Language) {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/language`,
      { method: "PUT", body: JSON.stringify({ language }) },
      token,
    );
  },

  getState(code: string, token: string): Promise<AgreementState> {
    return requestJson<AgreementState>(`/api/agreements/${code}/state`, { method: "GET" }, token);
  },

  submitTerm(
    code: string,
    token: string,
    payload: {
      term_key: TermKey;
      status: "concrete" | "vague" | "missing";
      value: Record<string, unknown> | null;
      vague_code?: string | null;
      missing_reason?: string | null;
      attempts: number;
      explicit_confirmed: boolean;
    },
  ): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/terms`,
      { method: "POST", body: JSON.stringify(payload) },
      token,
    );
  },

  completeCollection(code: string, token: string): Promise<AgreementState> {
    return requestJson<AgreementState>(`/api/agreements/${code}/complete-collection`, { method: "POST" }, token);
  },

  addAdditionalTerm(
    code: string,
    token: string,
    payload: { text: string; language: Language; explicit_confirmed: boolean },
  ): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/additional-terms`,
      { method: "POST", body: JSON.stringify(payload) },
      token,
    );
  },

  removeAdditionalTerm(code: string, token: string, itemId: string): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/additional-terms/${itemId}`,
      { method: "DELETE" },
      token,
    );
  },

  decideAdditionalTerm(
    code: string,
    token: string,
    itemId: string,
    proposalVersion: number,
    decision: "yes" | "no",
  ): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/additional-terms/${itemId}/decision`,
      { method: "POST", body: JSON.stringify({ proposal_version: proposalVersion, decision }) },
      token,
    );
  },

  correctAdditionalTerm(
    code: string,
    token: string,
    itemId: string,
    payload: {
      proposal_version: number;
      action: "propose" | "not_agreed";
      proposed_text?: string | null;
      explicit_confirmed: boolean;
    },
  ): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/additional-terms/${itemId}/correct`,
      { method: "POST", body: JSON.stringify(payload) },
      token,
    );
  },

  clarifyTerm(
    code: string,
    token: string,
    termKey: TermKey,
    payload: { action: "propose" | "not_agreed"; value?: Record<string, unknown> | null; explicit_confirmed: boolean },
  ): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/terms/${termKey}/clarify`,
      { method: "POST", body: JSON.stringify(payload) },
      token,
    );
  },

  decideProposal(
    code: string,
    token: string,
    termKey: TermKey,
    proposalVersion: number,
    decision: "yes" | "no",
  ): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/terms/${termKey}/decision`,
      { method: "POST", body: JSON.stringify({ proposal_version: proposalVersion, decision }) },
      token,
    );
  },

  correctProposal(
    code: string,
    token: string,
    termKey: TermKey,
    payload: {
      proposal_version: number;
      action: "propose" | "not_agreed";
      value?: Record<string, unknown> | null;
      explicit_confirmed: boolean;
    },
  ): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/terms/${termKey}/correct`,
      { method: "POST", body: JSON.stringify(payload) },
      token,
    );
  },

  endEarly(code: string, token: string): Promise<AgreementState> {
    return requestJson<AgreementState>(
      `/api/agreements/${code}/end-early`,
      { method: "POST", body: JSON.stringify({ confirm_end_early: true }) },
      token,
    );
  },

  deleteAgreement(code: string, token: string): Promise<{ deleted: boolean; code: string }> {
    return requestJson<{ deleted: boolean; code: string }>(
      `/api/agreements/${code}`,
      { method: "DELETE", body: JSON.stringify({ confirm_delete: true }) },
      token,
    );
  },

  startDemo(scenario: "balanced_mix" | "all_match" | "disagreement", workerLang: Language, employerLang: Language) {
    return requestJson<{
      is_demo: boolean;
      demo_notice: string;
      code: string;
      scenario: string;
      worker_token: string;
      employer_token: string;
    }>("/api/demo/start", {
      method: "POST",
      body: JSON.stringify({
        scenario,
        worker_language: workerLang,
        employer_language: employerLang,
      }),
    });
  },
};
