import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

const mockCapabilities = {
  ai_available: false,
  ai_mode: "deterministic_fallback",
  ai_model: null,
  ai_reason: "GEMINI_API_KEY is not configured.",
  retention_days: 7,
  supported_languages: ["en", "hi"],
  disclaimer_en: "This is a record of what both people confirmed. It is not a legal contract or legal advice.",
  disclaimer_hi: "यह दोनों लोगों द्वारा पुष्टि की गई बातों का रिकॉर्ड है।",
};

const mockQuestions = {
  language: "en",
  terms: [
    { term_key: "salary", title: "Monthly Salary", prompt: "What monthly salary?", hint: "e.g. 10,000" },
    { term_key: "hours", title: "Daily Working Hours", prompt: "How many hours?", hint: "e.g. 8" },
    { term_key: "weekly_off", title: "Weekly Off", prompt: "Which day off?", hint: "e.g. Sunday" },
    { term_key: "paid_leave", title: "Paid Leave", prompt: "How many days?", hint: "e.g. 2" },
    { term_key: "duties", title: "Duties", prompt: "Which duties?", hint: "e.g. Cooking" },
    { term_key: "advance", title: "Advance", prompt: "Any advance?", hint: "e.g. No advance" },
    { term_key: "notice_period", title: "Notice Period", prompt: "How many days?", hint: "e.g. 15" },
  ],
  neutral_clarification: "Zubaan does not decide who is right.",
  silence_prompt: "Would you like to continue?",
  off_topic_redirect: "Please answer for this term.",
  disclaimer: "This is a record of what both people confirmed. It is not a legal contract or legal advice.",
};

describe("Zubaan Frontend Core Flows", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows honest AI fallback banner on landing, supports Hindi toggle, and interactive 7-term explorer", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify(mockCapabilities), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify(mockQuestions), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    render(<App />);

    expect(await screen.findByText(/Fallback Mode Active/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Clear work terms\. Both voices heard\./i).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("tab", { name: /Notice Period/i }));
    expect(screen.getByText(/30-day\/month prototype rule/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "हिन्दी" }));
    expect((await screen.findAllByText(/स्पष्ट काम की शर्तें/i)).length).toBeGreaterThan(0);
  });

  it("terminates without creating agreement when consent is declined", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify(mockCapabilities), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify(mockQuestions), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    render(<App />);

    const startButtons = await screen.findAllByRole("button", { name: /Start New Discussion/i });
    fireEvent.click(startButtons[0]);
    fireEvent.click(screen.getByRole("button", { name: /Worker/i }));
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));

    expect(screen.getByRole("heading", { name: /Privacy & Consent/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /I do not agree/i }));

    expect(screen.getByText(/Session cancelled/i)).toBeInTheDocument();
    const postCalls = fetchSpy.mock.calls.filter(([url]) => String(url).includes("/api/agreements"));
    expect(postCalls).toHaveLength(0);
  });

  it("renders voice-first collection with honest speech-unsupported fallback when browser lacks SpeechRecognition", async () => {
    window.sessionStorage.setItem(
      "zubaan_session_v1",
      JSON.stringify({ code: "654321", role: "worker", roleToken: "tok_w", language: "en" }),
    );
    const collectingState = {
      code: "654321",
      role: "worker",
      other_role: "employer",
      is_demo: false,
      language: "en",
      other_language: "en",
      freedom_status: "free",
      other_joined: false,
      other_paused: false,
      my_completed: false,
      other_completed: false,
      my_answered_count: 0,
      total_terms: 7,
      disclosure_allowed: false,
      ended_early: false,
      ended_by: null,
      all_resolved: false,
      summary_available: false,
      created_at: "2026-11-29T10:00:00Z",
      expires_at: "2026-12-06T10:00:00Z",
      my_terms: {
        salary: null,
        hours: null,
        weekly_off: null,
        paid_leave: null,
        duties: null,
        advance: null,
        notice_period: null,
      },
      comparison_terms: null,
      summary: null,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify(mockCapabilities), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify(mockQuestions), { status: 200 });
      }
      if (url.includes("/api/agreements/654321/state")) {
        return new Response(JSON.stringify(collectingState), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    render(<App />);

    expect(await screen.findByText(/What monthly salary\?/i)).toBeInTheDocument();
    expect(screen.getByText(/Browser speech recognition is unavailable/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Typed Fallback/i)).toBeInTheDocument();
  });

  it("handles Demo Mode summary and displays exact non-legal disclaimer", async () => {
    const demoState = {
      code: "123456",
      role: "worker",
      other_role: "employer",
      is_demo: true,
      language: "en",
      other_language: "en",
      freedom_status: "free",
      other_joined: true,
      other_paused: false,
      my_completed: true,
      other_completed: true,
      my_answered_count: 7,
      total_terms: 7,
      disclosure_allowed: true,
      ended_early: false,
      ended_by: null,
      all_resolved: true,
      summary_available: true,
      created_at: "2026-11-29T10:00:00Z",
      expires_at: "2026-12-06T10:00:00Z",
      my_terms: {},
      comparison_terms: [],
      summary: {
        agreement_code: "123456",
        date_iso: "2026-11-29",
        created_at: "2026-11-29T10:00:00Z",
        expires_at: "2026-12-06T10:00:00Z",
        is_demo: true,
        ended_early: false,
        is_complete: true,
        disclaimer_en: "This is a record of what both people confirmed. It is not a legal contract or legal advice.",
        disclaimer_hi: "यह दोनों लोगों द्वारा पुष्टि की गई बातों का रिकॉर्ड है।",
        counts: { confirmed: 6, not_agreed: 1, unresolved: 0 },
        terms: [
          {
            term_key: "salary",
            title_en: "Monthly Salary",
            title_hi: "मासिक वेतन",
            summary_status: "CONFIRMED",
            comparison_status: "MATCH",
            confirmed_value: { amount_inr: 12000, explicit_zero: false },
            display_en: "₹12,000 / month",
            display_hi: "₹12,000 प्रति माह",
            worker_display_en: "₹12,000 / month",
            worker_display_hi: "₹12,000 प्रति माह",
            employer_display_en: "₹12,000 / month",
            employer_display_hi: "₹12,000 प्रति माह",
            normalization_note_en: null,
            normalization_note_hi: null,
            resolution_note: "mutually_confirmed",
          },
        ],
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify(mockCapabilities), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify(mockQuestions), { status: 200 });
      }
      if (url.includes("/api/demo/start")) {
        return new Response(
          JSON.stringify({
            is_demo: true,
            code: "123456",
            worker_token: "w_tok",
            employer_token: "e_tok",
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/agreements/123456/state")) {
        return new Response(JSON.stringify(demoState), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    render(<App />);

    const demoBtns = await screen.findAllByRole("button", { name: /Try Demo Mode/i });
    fireEvent.click(demoBtns[0]);
    fireEvent.click(await screen.findByRole("button", { name: /All 7 Terms Matching/i }));

    await waitFor(() => {
      expect(screen.getByText(/Confirmed Terms Record/i)).toBeInTheDocument();
    });
    expect(screen.getAllByText(/DEMONSTRATION MODE — SAMPLE DATA/i).length).toBeGreaterThan(0);
    expect(
      screen.getByText("This is a record of what both people confirmed. It is not a legal contract or legal advice."),
    ).toBeInTheDocument();
  });

  it("creates Hindi worker session on consent accept and prevents duplicate creation if getState fails once", async () => {
    let createCalls = 0;
    let stateCalls = 0;
    const createdState = {
      code: "778899",
      role: "worker",
      other_role: "employer",
      is_demo: false,
      language: "hi",
      other_language: "en",
      freedom_status: "pending",
      other_joined: false,
      other_paused: false,
      my_completed: false,
      other_completed: false,
      my_answered_count: 0,
      total_terms: 7,
      disclosure_allowed: false,
      ended_early: false,
      ended_by: null,
      all_resolved: false,
      summary_available: false,
      created_at: "2026-11-30T10:00:00Z",
      expires_at: "2026-12-07T10:00:00Z",
      my_terms: {},
      comparison_terms: null,
      summary: null,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify(mockCapabilities), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify({ ...mockQuestions, language: "hi" }), { status: 200 });
      }
      if (url.endsWith("/api/agreements")) {
        createCalls += 1;
        return new Response(
          JSON.stringify({ code: "778899", role: "worker", role_token: "tok_hi_1", language: "hi", expires_at: "2026-12-07T10:00:00Z" }),
          { status: 200 },
        );
      }
      if (url.includes("/api/agreements/778899/state")) {
        stateCalls += 1;
        if (stateCalls === 1) {
          return new Response(JSON.stringify({ detail: "Temporary DB timeout" }), { status: 503 });
        }
        return new Response(JSON.stringify(createdState), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "हिन्दी" }));
    const hiStart = await screen.findAllByRole("button", { name: /नया सत्र शुरू करें/i });
    fireEvent.click(hiStart[0]);
    fireEvent.click(screen.getByRole("button", { name: /कामगार/i }));
    fireEvent.click(screen.getByRole("button", { name: /आगे बढ़ें/i }));

    // Only one checkbox on the consolidated consent screen
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(1);
    fireEvent.click(checkboxes[0]);

    // Switching language during consent preserves the checked state within the same draft flow
    fireEvent.click(screen.getByRole("button", { name: "English" }));
    expect(screen.getByRole("checkbox")).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "हिन्दी" }));
    expect(screen.getByRole("checkbox")).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: /आगे बढ़ें/i }));

    expect(await screen.findByText(/Temporary DB timeout/i)).toBeInTheDocument();
    expect(createCalls).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /आगे बढ़ें/i }));
    expect(await screen.findByText(/क्या आप अभी बिना किसी दबाव के खुलकर बोल सकते हैं\?/i)).toBeInTheDocument();
    expect(createCalls).toBe(1);
    expect(window.sessionStorage.getItem("zubaan_session_v1")).toContain("778899");
  });

  it("handles browser SpeechRecognition network error honestly with Retry Voice and Typed Fallback", async () => {
    class MockNetworkFailSpeech {
      lang = "en-IN";
      interimResults = true;
      continuous = false;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onresult: (() => void) | null = null;
      onerror: ((ev: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        this.onstart?.();
        this.onerror?.({ error: "network" });
        this.onend?.();
      }
      stop() {}
      abort() {}
    }

    (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = MockNetworkFailSpeech;
    window.sessionStorage.setItem(
      "zubaan_session_v1",
      JSON.stringify({ code: "654321", role: "worker", roleToken: "tok_w", language: "en" }),
    );
    const collectingState = {
      code: "654321",
      role: "worker",
      other_role: "employer",
      is_demo: false,
      language: "en",
      other_language: "en",
      my_consent_accepted: true,
      freedom_status: "free",
      other_joined: false,
      other_paused: false,
      my_completed: false,
      other_completed: false,
      my_answered_count: 0,
      total_terms: 7,
      disclosure_allowed: false,
      ended_early: false,
      ended_by: null,
      all_resolved: false,
      summary_available: false,
      created_at: "2026-11-30T10:00:00Z",
      expires_at: "2026-12-07T10:00:00Z",
      my_terms: {
        salary: null,
        hours: null,
        weekly_off: null,
        paid_leave: null,
        duties: null,
        advance: null,
        notice_period: null,
      },
      comparison_terms: null,
      summary: null,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify(mockCapabilities), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify(mockQuestions), { status: 200 });
      }
      if (url.includes("/api/agreements/654321/state")) {
        return new Response(JSON.stringify(collectingState), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    try {
      render(<App />);
      const micBtn = await screen.findByRole("button", { name: /Tap microphone to speak/i });
      fireEvent.click(micBtn);

      expect(await screen.findByText(/Browser speech service unavailable \('network' error\)/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Retry Voice/i })).toBeInTheDocument();
      // Never shows fake listening state after network failure
      expect(screen.queryByText(/Listening… speak clearly/i)).not.toBeInTheDocument();
    } finally {
      delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    }
  });

  it("recovers cleanly after an expired/deleted session without wiping the next new session", async () => {
    window.sessionStorage.setItem(
      "zubaan_session_v1",
      JSON.stringify({ code: "111111", role: "employer", roleToken: "dead_tok", language: "en" }),
    );
    const aliveState = {
      code: "222222",
      role: "employer",
      other_role: "worker",
      is_demo: false,
      language: "en",
      other_language: "hi",
      freedom_status: "pending",
      other_joined: true,
      other_paused: false,
      my_completed: false,
      other_completed: false,
      my_answered_count: 0,
      total_terms: 7,
      disclosure_allowed: false,
      ended_early: false,
      ended_by: null,
      all_resolved: false,
      summary_available: false,
      created_at: "2026-11-30T10:00:00Z",
      expires_at: "2026-12-07T10:00:00Z",
      my_terms: {},
      comparison_terms: null,
      summary: null,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify(mockCapabilities), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify(mockQuestions), { status: 200 });
      }
      if (url.includes("/api/agreements/111111/state")) {
        return new Response(JSON.stringify({ detail: "Agreement not found or expired." }), { status: 404 });
      }
      if (url.endsWith("/api/agreements/join")) {
        return new Response(
          JSON.stringify({ code: "222222", role: "employer", role_token: "tok_222", language: "en", expires_at: "2026-12-07T10:00:00Z" }),
          { status: 200 },
        );
      }
      if (url.includes("/api/agreements/222222/state")) {
        return new Response(JSON.stringify(aliveState), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    render(<App />);
    expect(await screen.findByText(/This session has expired or was deleted\./i)).toBeInTheDocument();

    const joinButtons = screen.getAllByRole("button", { name: /Join with 6-Digit Code/i });
    fireEvent.click(joinButtons[0]);
    fireEvent.change(screen.getByLabelText(/Enter the 6-digit joining code/i), { target: { value: "222222" } });
    fireEvent.click(screen.getByRole("button", { name: /Employer/i }));
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));

    expect(await screen.findByText(/Are you able to speak freely right now\?/i)).toBeInTheDocument();
  });

  it("handles Gemini voice capture (MediaRecorder -> /api/transcribe -> /api/extract) and mic permission denied honestly", async () => {
    const aiCapabilities = {
      ...mockCapabilities,
      ai_available: true,
      ai_mode: "gemini_configured",
      ai_model: "gemini-3.5-flash-lite",
      speech_transcribe_available: true,
      speech_transcribe_model: "gemini-3.5-transcribe",
    };
    window.sessionStorage.setItem(
      "zubaan_session_v1",
      JSON.stringify({ code: "654321", role: "worker", roleToken: "tok_w", language: "en" }),
    );
    const collectingState = {
      code: "654321",
      role: "worker",
      other_role: "employer",
      is_demo: false,
      language: "en",
      other_language: "en",
      my_consent_accepted: true,
      freedom_status: "free",
      other_joined: false,
      other_paused: false,
      my_completed: false,
      other_completed: false,
      my_answered_count: 0,
      total_terms: 7,
      disclosure_allowed: false,
      ended_early: false,
      ended_by: null,
      all_resolved: false,
      summary_available: false,
      created_at: "2026-11-30T10:00:00Z",
      expires_at: "2026-12-07T10:00:00Z",
      my_terms: {
        salary: null,
        hours: null,
        weekly_off: null,
        paid_leave: null,
        duties: null,
        advance: null,
        notice_period: null,
      },
      comparison_terms: null,
      summary: null,
    };

    const origMediaDevices = navigator.mediaDevices;
    const origMediaRecorder = (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;

    class MockMediaRecorder {
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstart: (() => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      static isTypeSupported() {
        return true;
      }
      start() {
        this.state = "recording";
        this.onstart?.();
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array(256)], { type: "audio/webm" }) });
        void this.onstop?.();
      }
    }

    let denyOnce = true;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          if (denyOnce) {
            denyOnce = false;
            const err = new Error("Permission denied");
            err.name = "NotAllowedError";
            throw err;
          }
          return { getTracks: () => [{ stop: vi.fn() }] };
        }),
      },
    });
    (window as unknown as { MediaRecorder?: unknown }).MediaRecorder = MockMediaRecorder;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify(aiCapabilities), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify(mockQuestions), { status: 200 });
      }
      if (url.includes("/api/agreements/654321/state")) {
        return new Response(JSON.stringify(collectingState), { status: 200 });
      }
      if (url.includes("/api/transcribe")) {
        return new Response(
          JSON.stringify({ transcript: "10,000 rupees", source: "gemini_transcribe", ai_available: true, error_kind: null, note: null }),
          { status: 200 },
        );
      }
      if (url.includes("/api/extract")) {
        return new Response(
          JSON.stringify({
            term_key: "salary",
            classification: "concrete",
            candidate_value: { amount_inr: 10000, explicit_zero: false },
            display_en: "₹10,000 / month",
            display_hi: "₹10,000 प्रति माह",
            readback_en: "10,000 rupees per month",
            readback_hi: "₹10,000 प्रति माह",
            requires_explicit_zero_confirm: false,
            normalization_note_en: null,
            normalization_note_hi: null,
            conflict_details: null,
            extraction_source: "gemini_assisted",
            ai_available: true,
            ai_note: "Extracted with Gemini",
            validation_errors: [],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    try {
      render(<App />);
      const micBtn = await screen.findByRole("button", { name: /Tap microphone to speak/i });

      // 1) Permission denied -> shows honest NotAllowed message cleanly
      fireEvent.click(micBtn);
      expect(await screen.findByText(/Microphone permission was denied/i)).toBeInTheDocument();

      // 2) Retry Voice -> starts recording -> tap to finish -> transcribes -> extracts -> Read-Back
      fireEvent.click(screen.getByRole("button", { name: /Retry Voice/i }));
      const stopBtn = await screen.findByRole("button", { name: /Listening… speak clearly/i });
      fireEvent.click(stopBtn);

      expect(await screen.findByText(/₹10,000 \/ month/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Yes, Confirm/i })).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: origMediaDevices });
      (window as unknown as { MediaRecorder?: unknown }).MediaRecorder = origMediaRecorder;
    }
  });

  it("interprets affirmative/correction replies via /api/interpret-confirmation and supports additional terms & safe logo nav", async () => {
    window.sessionStorage.setItem(
      "zubaan_session_v1",
      JSON.stringify({ code: "998877", role: "worker", roleToken: "tok_9988", language: "en" }),
    );
    const termsState: Record<string, unknown> = {
      salary: { status: "concrete", value: { amount_inr: 10000, explicit_zero: false }, attempts: 1, display_en: "₹10,000 / month", display_hi: "₹10,000" },
      hours: { status: "concrete", value: { daily_hours: 8 }, attempts: 1, display_en: "8 hours / day", display_hi: "8 घंटे" },
      weekly_off: { status: "concrete", value: { no_weekly_off: false, days: ["sun"] }, attempts: 1, display_en: "Sunday", display_hi: "रविवार" },
      paid_leave: { status: "concrete", value: { days_per_month: 2 }, attempts: 1, display_en: "2 day(s) / month", display_hi: "2 दिन" },
      duties: { status: "concrete", value: { categories: ["cooking"], other_text: null }, attempts: 1, display_en: "Cooking", display_hi: "खाना" },
      advance: { status: "concrete", value: { amount_inr: 0, repayment_method: "none" }, attempts: 1, display_en: "No advance", display_hi: "कोई नहीं" },
      notice_period: null,
    };
    let currentAddTerms: Array<{ id: string; added_by: string; text: string; state: string }> = [];
    let submitTermCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/capabilities")) {
        return new Response(JSON.stringify({ ...mockCapabilities, ai_available: true }), { status: 200 });
      }
      if (url.includes("/api/questions")) {
        return new Response(JSON.stringify(mockQuestions), { status: 200 });
      }
      if (url.includes("/api/agreements/998877/state")) {
        return new Response(
          JSON.stringify({
            code: "998877",
            role: "worker",
            other_role: "employer",
            is_demo: false,
            language: "en",
            other_language: "en",
            my_consent_accepted: true,
            freedom_status: "free",
            other_joined: true,
            other_paused: false,
            my_completed: false,
            other_completed: false,
            my_answered_count: 6,
            total_terms: 7,
            disclosure_allowed: false,
            ended_early: false,
            ended_by: null,
            all_resolved: false,
            summary_available: false,
            created_at: "2026-11-30T10:00:00Z",
            expires_at: "2026-12-07T10:00:00Z",
            my_terms: termsState,
            my_additional_terms: currentAddTerms,
            comparison_terms: null,
            summary: null,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/extract")) {
        const body = JSON.parse(String(init?.body || "{}"));
        const days = String(body.utterance).includes("30") ? 30 : 15;
        return new Response(
          JSON.stringify({
            term_key: "notice_period",
            classification: "concrete",
            candidate_value: { days, normalized_from_months: false, original_months: null },
            display_en: `${days} day(s)`,
            display_hi: `${days} दिन`,
            readback_en: `${days} days`,
            readback_hi: `${days} दिन`,
            requires_explicit_zero_confirm: false,
            extraction_source: "gemini_assisted",
            ai_available: true,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/interpret-confirmation")) {
        const body = JSON.parse(String(init?.body || "{}"));
        if (String(body.utterance).toLowerCase().includes("haan")) {
          return new Response(
            JSON.stringify({ intent: "affirm", corrected_utterance: null, source: "gemini_assisted", ai_available: true }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ intent: "correction", corrected_utterance: "30 days", source: "gemini_assisted", ai_available: true }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/agreements/998877/terms")) {
        submitTermCalls += 1;
        termsState.notice_period = { status: "concrete", value: { days: 30 }, attempts: 2, display_en: "30 day(s)", display_hi: "30 दिन" };
        return new Response(
          JSON.stringify({
            code: "998877",
            role: "worker",
            other_role: "employer",
            is_demo: false,
            language: "en",
            other_language: "en",
            my_consent_accepted: true,
            freedom_status: "free",
            other_joined: true,
            other_paused: false,
            my_completed: false,
            other_completed: false,
            my_answered_count: 7,
            total_terms: 7,
            disclosure_allowed: false,
            ended_early: false,
            ended_by: null,
            all_resolved: false,
            summary_available: false,
            created_at: "2026-11-30T10:00:00Z",
            expires_at: "2026-12-07T10:00:00Z",
            my_terms: termsState,
            my_additional_terms: currentAddTerms,
            comparison_terms: null,
            summary: null,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/agreements/998877/additional-terms")) {
        currentAddTerms = [{ id: "add_1", added_by: "worker", text: "Tea break 15 minutes", state: "COLLECTING" }];
        return new Response(
          JSON.stringify({
            code: "998877",
            role: "worker",
            other_role: "employer",
            is_demo: false,
            language: "en",
            other_language: "en",
            my_consent_accepted: true,
            freedom_status: "free",
            other_joined: true,
            other_paused: false,
            my_completed: false,
            other_completed: false,
            my_answered_count: 7,
            total_terms: 7,
            disclosure_allowed: false,
            ended_early: false,
            ended_by: null,
            all_resolved: false,
            summary_available: false,
            created_at: "2026-11-30T10:00:00Z",
            expires_at: "2026-12-07T10:00:00Z",
            my_terms: termsState,
            my_additional_terms: currentAddTerms,
            comparison_terms: null,
            summary: null,
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    render(<App />);
    // Term 7 opens first since terms 1..6 were already answered
    expect(await screen.findByRole("heading", { name: /How many days\?/i })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Typed Fallback/i), { target: { value: "15 days" } });
    fireEvent.click(screen.getByRole("button", { name: /Check Answer/i }));
    expect(await screen.findByText(/15 day\(s\)/i)).toBeInTheDocument();

    // Reply 'Nahi 30 days' -> interpreted as correction -> updates readback to 30 day(s)
    fireEvent.change(screen.getByPlaceholderText(/Or type reply/i), { target: { value: "No 30 days" } });
    const checkButtons = screen.getAllByRole("button", { name: /Check Answer/i });
    fireEvent.click(checkButtons[0]);
    expect(await screen.findByText(/30 day\(s\)/i)).toBeInTheDocument();

    // Reply 'Haan' -> interpreted cleanly as affirm -> saves Term 7 and advances to Optional Additional Terms!
    fireEvent.change(screen.getByPlaceholderText(/Or type reply/i), { target: { value: "Haan" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Check Answer/i })[0]);
    expect(await screen.findByText(/Is there anything else you would like to discuss or add/i)).toBeInTheDocument();
    expect(submitTermCalls).toBe(1);

    // Add extra term and confirm via 'Haan'
    fireEvent.change(screen.getByPlaceholderText(/Type or speak an extra work term/i), {
      target: { value: "Tea break 15 minutes" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Review Extra Term/i }));
    expect((await screen.findAllByText(/Tea break 15 minutes/i)).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByPlaceholderText(/Or type reply/i), { target: { value: "Haan" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Check Answer/i })[0]);
    expect(await screen.findByText(/Additional term saved/i)).toBeInTheDocument();

    // Click Zubaan logo -> returns to Landing cleanly WITHOUT destroying session -> click Resume Session!
    fireEvent.click(screen.getByRole("button", { name: /Return to Home/i }));
    expect(await screen.findByText(/Active session in progress/i)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /Resume Session/i })[0]);
    expect(await screen.findByText(/Is there anything else you would like to discuss or add/i)).toBeInTheDocument();
  });
});
