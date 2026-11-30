import {
  Briefcase,
  Check,
  KeyRound,
  PauseCircle,
  ShieldCheck,
  Trash2,
  User,
} from "lucide-react";
import type { Translations } from "../i18n/en";
import type { Language, Role } from "../types";
import { WorkspaceHeader } from "./WorkspaceHeader";

export type SetupStep = "role" | "join_code" | "consent" | "consent_declined" | "freedom";

interface SetupFlowProps {
  mode: "create" | "join";
  step: SetupStep;
  role: Role | null;
  language: Language;
  joinCode: string;
  consentAccepted: boolean;
  error: string | null;
  busy: boolean;
  t: Translations;
  onGoHome: () => void;
  onBackHome: () => void;
  onBackToRole?: () => void;
  onSelectRole: (role: Role) => void;
  onSelectLanguage: (lang: Language) => void;
  onJoinCodeChange: (code: string) => void;
  onConsentToggle: (checked: boolean) => void;
  onContinueFromRole: () => void;
  onAcceptConsent: () => void;
  onDeclineConsent: () => void;
  onFreedomChoice: (choice: "free" | "paused" | "stopped") => void;
}

export function SetupFlow({
  mode,
  step,
  role,
  language,
  joinCode,
  consentAccepted,
  error,
  busy,
  t,
  onGoHome,
  onBackHome,
  onBackToRole,
  onSelectRole,
  onSelectLanguage,
  onJoinCodeChange,
  onConsentToggle,
  onContinueFromRole,
  onAcceptConsent,
  onDeclineConsent,
  onFreedomChoice,
}: SetupFlowProps) {
  if (step === "consent_declined") {
    return (
      <div className="z-ws-page">
        <WorkspaceHeader t={t} language={language} onGoHome={onGoHome} onLanguageChange={onSelectLanguage} />
        <main className="z-ws-main">
          <div className="z-state-stage">
            <h1 className="z-setup-title">{t.consentDeclinedTitle}</h1>
            <p className="z-setup-lead" style={{ marginInline: "auto" }}>
              {t.consentDeclinedBody}
            </p>
            <button type="button" className="btn btn-obsidian btn-pill-lg" onClick={onBackHome}>
              {t.back}
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="z-ws-page">
      <WorkspaceHeader
        t={t}
        language={language}
        onGoHome={onGoHome}
        onLanguageChange={onSelectLanguage}
        onBack={step === "consent" && onBackToRole ? onBackToRole : onBackHome}
        backLabel={t.back}
        backDisabled={busy}
      />

      <main className="z-ws-main z-ws-main-narrow">
        {/* Refined 3-step breadcrumb tracker */}
        <div className="z-setup-stepper" aria-hidden="true">
          <span className={`z-setup-dot ${step === "role" || step === "join_code" ? "active" : "done"}`}>
            01
          </span>
          <span className="z-setup-line" />
          <span className={`z-setup-dot ${step === "consent" ? "active" : step === "freedom" ? "done" : ""}`}>
            02
          </span>
          <span className="z-setup-line" />
          <span className={`z-setup-dot ${step === "freedom" ? "active" : ""}`}>03</span>
        </div>

        {error && (
          <div className="alert alert-rust" role="alert">
            {error}
          </div>
        )}

        {(step === "role" || step === "join_code") && (
          <section className="z-setup-card">
            <div className="z-setup-eyebrow">
              {mode === "join"
                ? language === "hi"
                  ? "01 · कोड से जुड़ें"
                  : "01 · Join Agreement"
                : language === "hi"
                ? "01 · आपकी भूमिका"
                : "01 · Your Role"}
            </div>

            {mode === "join" && (
              <div className="z-code-field-panel">
                <label htmlFor="join-code-input" className="z-field-label">
                  <KeyRound size={17} aria-hidden="true" />
                  <span>{t.joinCodeLabel}</span>
                </label>
                <input
                  id="join-code-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="z-code-input"
                  placeholder={t.joinCodePlaceholder}
                  value={joinCode}
                  onChange={(e) => onJoinCodeChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
                />
                <div className="z-code-explainer">
                  <strong>{t.joinCodeWhyTitle}</strong>
                  <p className="muted-sm">{t.joinCodeWhyBody}</p>
                </div>
              </div>
            )}

            <h1 className="z-setup-title">
              {t.chooseRoleTitle}
              <span className="z-punct">.</span>
            </h1>

            <div className="z-role-grid">
              <button
                type="button"
                className={`z-role-card ${role === "worker" ? "selected" : ""}`}
                onClick={() => onSelectRole("worker")}
              >
                <span className="z-role-icon">
                  <User size={22} aria-hidden="true" />
                </span>
                <div>
                  <div className="z-role-title">{t.roleWorker}</div>
                  <div className="z-role-desc">{t.roleWorkerDesc}</div>
                </div>
              </button>

              <button
                type="button"
                className={`z-role-card ${role === "employer" ? "selected" : ""}`}
                onClick={() => onSelectRole("employer")}
              >
                <span className="z-role-icon">
                  <Briefcase size={22} aria-hidden="true" />
                </span>
                <div>
                  <div className="z-role-title">{t.roleEmployer}</div>
                  <div className="z-role-desc">{t.roleEmployerDesc}</div>
                </div>
              </button>
            </div>

            <button
              type="button"
              className="btn btn-obsidian btn-full btn-pill-lg"
              disabled={!role || (mode === "join" && joinCode.length !== 6) || busy}
              onClick={onContinueFromRole}
            >
              {t.continueBtn}
            </button>
          </section>
        )}

        {step === "consent" && (
          <section className="z-setup-card">
            <div className="z-setup-eyebrow">
              {language === "hi" ? "02 · गोपनीयता और सहमति" : "02 · Privacy & Consent"}
            </div>
            <h1 className="z-setup-title">
              {t.consentTitle}
              <span className="z-punct">.</span>
            </h1>
            <p className="z-setup-lead">{t.consentLead}</p>

            <div className="z-consent-box">
              <ul className="z-consent-list">
                {t.consentPoints.map((pt, i) => (
                  <li key={i}>{pt}</li>
                ))}
              </ul>
            </div>

            <label className={`z-consent-check ${consentAccepted ? "checked" : ""}`}>
              <input
                type="checkbox"
                checked={consentAccepted}
                onChange={(e) => onConsentToggle(e.target.checked)}
              />
              <span>{t.consentAccept}</span>
            </label>

            <div className="z-stack-actions">
              <button
                type="button"
                className="btn btn-primary btn-full btn-pill-lg"
                disabled={!consentAccepted || busy}
                onClick={onAcceptConsent}
              >
                <Check size={19} aria-hidden="true" />
                <span>{t.continueBtn}</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-full"
                disabled={busy}
                onClick={onDeclineConsent}
              >
                {t.consentDecline}
              </button>
            </div>
          </section>
        )}

        {step === "freedom" && (
          <section className="z-setup-card z-safety-stage">
            <div className="z-setup-eyebrow">
              <ShieldCheck size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} aria-hidden="true" />
              {t.freedomTitle}
            </div>
            <h1 className="z-setup-title">{t.freedomQuestion}</h1>

            <div className="z-stack-actions" style={{ marginTop: 26 }}>
              <button
                type="button"
                className="btn btn-primary btn-full btn-pill-lg"
                disabled={busy}
                onClick={() => onFreedomChoice("free")}
              >
                <Check size={19} aria-hidden="true" />
                <span>{t.freedomYes}</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-full"
                disabled={busy}
                onClick={() => onFreedomChoice("paused")}
              >
                <PauseCircle size={18} aria-hidden="true" />
                <span>{t.freedomPause}</span>
              </button>
              <button
                type="button"
                className="btn btn-danger-outline btn-full"
                disabled={busy}
                onClick={() => onFreedomChoice("stopped")}
              >
                <Trash2 size={18} aria-hidden="true" />
                <span>{t.freedomStop}</span>
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
