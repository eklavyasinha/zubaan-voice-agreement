import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { ComparisonLedger } from "./components/ComparisonLedger";
import { ConfirmModal } from "./components/ConfirmDeleteModal";
import { LandingPage } from "./components/LandingPage";
import { SetupFlow, type SetupStep } from "./components/SetupFlow";
import { SummaryScreen } from "./components/SummaryScreen";
import { VoiceSession } from "./components/VoiceSession";
import { WaitingRoom } from "./components/WaitingRoom";
import { WorkspaceHeader } from "./components/WorkspaceHeader";
import { useAgreementPoll } from "./hooks/useAgreementPoll";
import { getT } from "./i18n";
import type {
  Capabilities,
  Language,
  QuestionsBundle,
  Role,
  SessionCredentials,
} from "./types";

const SESSION_STORAGE_KEY = "zubaan_session_v1";
const DEMO_TOKENS_KEY = "zubaan_demo_tokens_v1";

interface DemoTokens {
  code: string;
  workerToken: string;
  employerToken: string;
}

function loadSavedSession(): SessionCredentials | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionCredentials;
    if (parsed.code && parsed.role && parsed.roleToken) return parsed;
    return null;
  } catch {
    return null;
  }
}

function saveSession(creds: SessionCredentials | null) {
  try {
    if (!creds) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(creds));
    }
  } catch {
    // Ignore storage unavailability
  }
}

function readDemoHashOnce(): SessionCredentials | null {
  try {
    const hash = window.location.hash;
    if (!hash.startsWith("#demo=")) return null;
    const encoded = hash.slice(6);
    const parsed = JSON.parse(decodeURIComponent(encoded)) as SessionCredentials;
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    if (parsed.code && parsed.role && parsed.roleToken) {
      saveSession({ ...parsed, isDemo: true });
      return { ...parsed, isDemo: true };
    }
    return null;
  } catch {
    return null;
  }
}

export function App() {
  const [session, setSession] = useState<SessionCredentials | null>(
    () => readDemoHashOnce() || loadSavedSession(),
  );
  const [demoTokens, setDemoTokens] = useState<DemoTokens | null>(() => {
    try {
      const raw = window.sessionStorage.getItem(DEMO_TOKENS_KEY);
      return raw ? (JSON.parse(raw) as DemoTokens) : null;
    } catch {
      return null;
    }
  });

  const [language, setLanguage] = useState<Language>(session?.language || "en");
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [serverOffline, setServerOffline] = useState(false);
  const [questions, setQuestions] = useState<QuestionsBundle | null>(null);

  const [setupMode, setSetupMode] = useState<"create" | "join" | null>(null);
  const [setupStep, setSetupStep] = useState<SetupStep>("role");
  const [draftRole, setDraftRole] = useState<Role | null>(null);
  const [joinCode, setJoinCode] = useState("");
  // Session/draft-scoped consent flag (never persisted globally across different agreements)
  const [draftConsentKey, setDraftConsentKey] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [recordViewMode, setRecordViewMode] = useState<"comparison" | "record" | null>(null);
  const [browseHome, setBrowseHome] = useState(false);
  const pendingCreationRef = useRef<{ key: string; creds: SessionCredentials } | null>(null);

  const t = getT(language);

  useEffect(() => {
    void api
      .getCapabilities()
      .then((cap) => {
        setCapabilities(cap);
        setServerOffline(false);
      })
      .catch((err) => {
        if (err instanceof ApiError && err.isNetworkError) {
          setServerOffline(true);
        }
      });
  }, []);

  useEffect(() => {
    void api.getQuestions(language).then(setQuestions).catch(() => null);
  }, [language]);

  const pollEnabled = Boolean(session?.code && session?.roleToken);
  const {
    state: agreementState,
    setState: setAgreementState,
    error: pollError,
    expiredOrDeleted,
    refresh: refreshState,
    resetPollFlags,
  } = useAgreementPoll(session?.code ?? null, session?.roleToken ?? null, pollEnabled, 5000);

  useEffect(() => {
    if (agreementState?.language && agreementState.language !== language) {
      setLanguage(agreementState.language);
    }
  }, [agreementState?.language, language]);

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      typeof window.scrollTo === "function" &&
      !/jsdom/i.test(window.navigator?.userAgent || "")
    ) {
      window.scrollTo(0, 0);
    }
  }, [
    session?.code,
    browseHome,
    setupMode,
    setupStep,
    agreementState?.freedom_status,
    agreementState?.my_completed,
    agreementState?.disclosure_allowed,
    agreementState?.all_resolved,
    agreementState?.summary_available,
    recordViewMode,
  ]);

  const clearAllSessionState = useCallback(() => {
    resetPollFlags();
    saveSession(null);
    try {
      window.sessionStorage.removeItem(DEMO_TOKENS_KEY);
    } catch {
      // Ignore
    }
    pendingCreationRef.current = null;
    setSession(null);
    setDemoTokens(null);
    setAgreementState(null);
    setSetupMode(null);
    setSetupStep("role");
    setDraftRole(null);
    setJoinCode("");
    setDraftConsentKey(null);
    setSetupError(null);
    setRecordViewMode(null);
    setBrowseHome(false);
  }, [resetPollFlags, setAgreementState]);

  useEffect(() => {
    if (expiredOrDeleted && session) {
      clearAllSessionState();
      setSetupError(
        language === "hi"
          ? "यह सत्र समाप्त हो गया है या हटा दिया गया है।"
          : "This session has expired or was deleted.",
      );
    }
  }, [clearAllSessionState, expiredOrDeleted, language, session]);

  const currentAttemptKey = setupMode && draftRole ? `${setupMode}:${draftRole}:${setupMode === "join" ? joinCode : "new"}` : null;
  const isDraftConsentChecked = Boolean(currentAttemptKey && draftConsentKey === currentAttemptKey);

  const handleLaunchDemo = async (
    scenario: "balanced_mix" | "all_match" | "disagreement",
    workerLang: Language,
    employerLang: Language,
  ) => {
    const res = await api.startDemo(scenario, workerLang, employerLang);
    const creds: SessionCredentials = {
      code: res.code,
      role: "worker",
      roleToken: res.worker_token,
      language: workerLang,
      isDemo: true,
    };
    const tokens: DemoTokens = {
      code: res.code,
      workerToken: res.worker_token,
      employerToken: res.employer_token,
    };
    resetPollFlags();
    saveSession(creds);
    try {
      window.sessionStorage.setItem(DEMO_TOKENS_KEY, JSON.stringify(tokens));
    } catch {
      // Ignore
    }
    setDemoTokens(tokens);
    setSession(creds);
    setLanguage(workerLang);
    setRecordViewMode(null);
    setBrowseHome(false);
  };

  const handleSwitchDemoRole = (role: Role) => {
    if (!demoTokens) return;
    const tok = role === "worker" ? demoTokens.workerToken : demoTokens.employerToken;
    const nextLang: Language = role === "worker" ? "hi" : "en";
    const creds: SessionCredentials = {
      code: demoTokens.code,
      role,
      roleToken: tok,
      language: nextLang,
      isDemo: true,
    };
    resetPollFlags();
    saveSession(creds);
    setSession(creds);
    setLanguage(nextLang);
    setRecordViewMode(null);
  };

  const handleOpenOtherDemoTab = () => {
    if (!demoTokens) return;
    const creds: SessionCredentials = {
      code: demoTokens.code,
      role: "employer",
      roleToken: demoTokens.employerToken,
      language: "en",
      isDemo: true,
    };
    const hash = `#demo=${encodeURIComponent(JSON.stringify(creds))}`;
    window.open(`${window.location.origin}/${hash}`, "_blank", "noopener");
  };

  const handleAcceptConsent = async () => {
    if (setupBusy || !draftRole || !setupMode || !currentAttemptKey) return;
    setSetupBusy(true);
    setSetupError(null);
    try {
      let creds =
        pendingCreationRef.current?.key === currentAttemptKey
          ? pendingCreationRef.current.creds
          : null;
      if (!creds) {
        const res =
          setupMode === "create"
            ? await api.createAgreement(draftRole, language, true)
            : await api.joinAgreement(joinCode, draftRole, language, true);
        if (!res.code || !res.role_token) {
          throw new ApiError(500, "Server returned an incomplete session response.");
        }
        creds = {
          code: res.code,
          role: res.role,
          roleToken: res.role_token,
          language: res.language,
        };
        pendingCreationRef.current = { key: currentAttemptKey, creds };
      }

      const initialState = await api.getState(creds.code, creds.roleToken);
      resetPollFlags();
      saveSession(creds);
      pendingCreationRef.current = null;
      setDraftConsentKey(null);
      setAgreementState(initialState);
      setSession(creds);
      setSetupMode(null);
      setSetupStep("freedom");
    } catch (err) {
      if (err instanceof ApiError) {
        let msg = err.message;
        if (language === "hi") {
          if (err.isNetworkError) {
            msg = "ज़ुबान सर्वर से संपर्क नहीं हो पा रहा है। कृपया जांचें कि बैकएंड पोर्ट 8000 पर चल रहा है।";
          } else if (err.status === 409) {
            msg = "इस समझौते में यह भूमिका पहले ही चुनी जा चुकी है।";
          } else if (err.status === 404) {
            msg = "अमान्य या समाप्त हो चुका सहमति कोड।";
          } else if (err.status === 429) {
            msg = "बहुत अधिक प्रयास। कृपया एक मिनट प्रतीक्षा कर फिर प्रयास करें।";
          }
        }
        setSetupError(msg);
        if (setupMode === "join" && !err.isNetworkError && (err.status === 404 || err.status === 409 || err.status === 429)) {
          pendingCreationRef.current = null;
          setDraftConsentKey(null);
          setSetupStep("role");
        }
      } else {
        setSetupError(err instanceof Error ? err.message : "Failed to start session.");
      }
    } finally {
      setSetupBusy(false);
    }
  };

  const handleFreedomChoice = async (choice: "free" | "paused" | "stopped") => {
    if (!session) return;
    if (choice === "stopped") {
      setShowDeleteModal(true);
      return;
    }
    setSetupBusy(true);
    setSetupError(null);
    try {
      await api.freedomCheck(session.code, session.roleToken, choice);
      await refreshState();
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : "Could not record safety check.");
    } finally {
      setSetupBusy(false);
    }
  };

  const handleLanguageSwitchInSession = async (nextLang: Language) => {
    setLanguage(nextLang);
    if (session) {
      const updatedCreds = { ...session, language: nextLang };
      saveSession(updatedCreds);
      setSession(updatedCreds);
      try {
        const nextState = await api.updateLanguage(session.code, session.roleToken, nextLang);
        setAgreementState(nextState);
      } catch {
        // State update optional during setup
      }
    }
  };

  const handlePauseSession = async () => {
    if (!session) return;
    await api.freedomCheck(session.code, session.roleToken, "paused").catch(() => null);
    await refreshState();
  };

  const handleConfirmDelete = async () => {
    if (!session) {
      clearAllSessionState();
      setShowDeleteModal(false);
      return;
    }
    setDeleteBusy(true);
    try {
      await api.deleteAgreement(session.code, session.roleToken);
      clearAllSessionState();
      setShowDeleteModal(false);
    } catch {
      clearAllSessionState();
      setShowDeleteModal(false);
    } finally {
      setDeleteBusy(false);
    }
  };

  if (!session || browseHome) {
    if (!setupMode || browseHome) {
      return (
        <>
          {serverOffline && (
            <div className="z-top-banner alert alert-rust" role="alert">
              {language === "hi"
                ? "ज़ुबान सर्वर अभी उपलब्ध नहीं है। कृपया बैकएंड (पोर्ट 8000) शुरू करें।"
                : "Zubaan backend server is currently unreachable on port 8000."}
            </div>
          )}
          {setupError && (
            <div className="z-top-banner alert alert-amber" role="status">
              {setupError}
            </div>
          )}
          <LandingPage
            language={language}
            t={t}
            capabilities={capabilities}
            activeSession={session ? { code: session.code, role: session.role } : null}
            onResumeActiveSession={() => {
              setBrowseHome(false);
              setSetupMode(null);
            }}
            onLanguageChange={setLanguage}
            onStartNew={() => {
              setBrowseHome(false);
              if (session) {
                clearAllSessionState();
              }
              setSetupError(null);
              setDraftConsentKey(null);
              pendingCreationRef.current = null;
              setSetupMode("create");
              setSetupStep("role");
              setDraftRole(null);
            }}
            onJoinExisting={() => {
              setBrowseHome(false);
              if (session) {
                clearAllSessionState();
              }
              setSetupError(null);
              setDraftConsentKey(null);
              pendingCreationRef.current = null;
              setSetupMode("join");
              setSetupStep("role");
              setDraftRole(null);
              setJoinCode("");
            }}
            onLaunchDemo={handleLaunchDemo}
          />
        </>
      );
    }

    return (
      <SetupFlow
        mode={setupMode}
        step={setupStep}
        role={draftRole}
        language={language}
        joinCode={joinCode}
        consentAccepted={isDraftConsentChecked}
        error={setupError}
        busy={setupBusy}
        t={t}
        onGoHome={() => {
          setSetupMode(null);
          setSetupError(null);
        }}
        onBackHome={() => {
          setSetupMode(null);
          setDraftConsentKey(null);
          setSetupError(null);
        }}
        onBackToRole={() => {
          setSetupError(null);
          setSetupStep("role");
        }}
        onSelectRole={(r) => {
          setDraftRole(r);
          setSetupError(null);
        }}
        onSelectLanguage={setLanguage}
        onJoinCodeChange={setJoinCode}
        onConsentToggle={(checked) => {
          setDraftConsentKey(checked && currentAttemptKey ? currentAttemptKey : null);
        }}
        onContinueFromRole={() => {
          setSetupError(null);
          setSetupStep("consent");
        }}
        onAcceptConsent={() => void handleAcceptConsent()}
        onDeclineConsent={() => {
          setDraftConsentKey(null);
          pendingCreationRef.current = null;
          setSetupStep("consent_declined");
          setDraftRole(null);
        }}
        onFreedomChoice={() => undefined}
      />
    );
  }

  if (!agreementState || !questions) {
    return (
      <div className="z-ws-page">
        <WorkspaceHeader t={t} language={language} onLanguageChange={setLanguage} />
        <main className="z-ws-main">
          <div className="z-state-stage">
            {pollError ? (
              <>
                <div className="alert alert-rust" role="alert">
                  {pollError}
                </div>
                <div className="inline-actions" style={{ justifyContent: "center" }}>
                  <button type="button" className="btn btn-primary" onClick={() => void refreshState()}>
                    {language === "hi" ? "पुनः प्रयास करें" : "Retry"}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={clearAllSessionState}>
                    {t.back}
                  </button>
                </div>
              </>
            ) : (
              <p className="z-setup-lead" style={{ marginInline: "auto", marginBottom: 0 }}>
                {language === "hi" ? "सत्र लोड हो रहा है…" : "Loading session…"}
              </p>
            )}
          </div>
        </main>
      </div>
    );
  }

  const deleteModal = (
    <ConfirmModal
      open={showDeleteModal}
      title={t.deleteModalTitle}
      body={t.deleteModalBody}
      confirmLabel={t.deleteConfirmBtn}
      cancelLabel={t.cancelBtn}
      danger
      busy={deleteBusy}
      onConfirm={() => void handleConfirmDelete()}
      onCancel={() => setShowDeleteModal(false)}
    />
  );

  // Never re-show consent if active session already recorded participant consent;
  // only show simple Safety Check when freedom_status === "pending".
  if (agreementState.freedom_status === "pending") {
    return (
      <>
        <SetupFlow
          mode="create"
          step="freedom"
          role={agreementState.role}
          language={language}
          joinCode={agreementState.code}
          consentAccepted={Boolean(agreementState.my_consent_accepted ?? true)}
          error={setupError}
          busy={setupBusy}
          t={t}
          onGoHome={() => setBrowseHome(true)}
          onBackHome={() => setShowDeleteModal(true)}
          onSelectRole={() => undefined}
          onSelectLanguage={(l) => void handleLanguageSwitchInSession(l)}
          onJoinCodeChange={() => undefined}
          onConsentToggle={() => undefined}
          onContinueFromRole={() => undefined}
          onAcceptConsent={() => undefined}
          onDeclineConsent={() => undefined}
          onFreedomChoice={(c) => void handleFreedomChoice(c)}
        />
        {deleteModal}
      </>
    );
  }

  if (agreementState.freedom_status === "paused") {
    return (
      <div className="z-ws-page">
        <WorkspaceHeader
          t={t}
          language={language}
          onGoHome={() => setBrowseHome(true)}
          onLanguageChange={(l) => void handleLanguageSwitchInSession(l)}
          role={agreementState.role}
          code={agreementState.code}
          onRequestDelete={() => setShowDeleteModal(true)}
        />
        <main className="z-ws-main">
          <div className="z-state-stage">
            <h1 className="z-setup-title">{t.pausedTitle}</h1>
            <p className="z-setup-lead" style={{ marginInline: "auto" }}>
              {t.pausedBody}
            </p>
            <div className="z-stack-actions">
              <button
                type="button"
                className="btn btn-primary btn-full btn-pill-lg"
                onClick={() => void handleFreedomChoice("free")}
              >
                {t.resumeBtn}
              </button>
              <button
                type="button"
                className="btn btn-danger-outline btn-full"
                onClick={() => setShowDeleteModal(true)}
              >
                {t.stopDeleteBtn}
              </button>
            </div>
          </div>
          {deleteModal}
        </main>
      </div>
    );
  }

  const effectiveRecordPayload = agreementState.summary || agreementState.record_preview || null;
  const shouldShowRecord =
    effectiveRecordPayload !== null &&
    (recordViewMode === "record" ||
      (recordViewMode !== "comparison" &&
        agreementState.summary_available &&
        (agreementState.ended_early || agreementState.all_resolved)));

  if (shouldShowRecord && effectiveRecordPayload) {
    return (
      <>
        <SummaryScreen
          summary={effectiveRecordPayload}
          isPreview={!agreementState.summary_available}
          disclosureAllowed={agreementState.disclosure_allowed}
          role={agreementState.role}
          language={language}
          t={t}
          onGoHome={() => setBrowseHome(true)}
          onBackToComparison={() => setRecordViewMode("comparison")}
          onLanguageChange={(l) => void handleLanguageSwitchInSession(l)}
          onRequestDelete={() => setShowDeleteModal(true)}
          onStartAnother={clearAllSessionState}
        />
        {deleteModal}
      </>
    );
  }

  if (agreementState.disclosure_allowed) {
    return (
      <>
        <ComparisonLedger
          state={agreementState}
          token={session.roleToken}
          capabilities={capabilities}
          t={t}
          onStateChange={setAgreementState}
          onLanguageChange={handleLanguageSwitchInSession}
          onGoHome={() => setBrowseHome(true)}
          onPause={() => void handlePauseSession()}
          onRequestDelete={() => setShowDeleteModal(true)}
          onSwitchDemoRole={agreementState.is_demo && demoTokens ? handleSwitchDemoRole : undefined}
          onOpenOtherDemoTab={agreementState.is_demo && demoTokens ? handleOpenOtherDemoTab : undefined}
          onViewSummary={() => setRecordViewMode("record")}
        />
        {deleteModal}
      </>
    );
  }

  if (agreementState.my_completed && !agreementState.other_completed) {
    return (
      <>
        <WaitingRoom
          state={agreementState}
          t={t}
          onGoHome={() => setBrowseHome(true)}
          onLanguageChange={handleLanguageSwitchInSession}
          onPause={() => void handlePauseSession()}
          onRequestDelete={() => setShowDeleteModal(true)}
        />
        {deleteModal}
      </>
    );
  }

  return (
    <>
      <VoiceSession
        state={agreementState}
        token={session.roleToken}
        questions={questions}
        capabilities={capabilities}
        t={t}
        onStateChange={setAgreementState}
        onLanguageChange={handleLanguageSwitchInSession}
        onGoHome={() => setBrowseHome(true)}
        onPause={() => void handlePauseSession()}
        onRequestDelete={() => setShowDeleteModal(true)}
      />
      {deleteModal}
    </>
  );
}

export default App;
