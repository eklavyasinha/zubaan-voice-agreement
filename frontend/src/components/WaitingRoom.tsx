import { useState } from "react";
import { Check, Clock, Copy, PauseCircle, ShieldCheck, Trash2 } from "lucide-react";
import type { Translations } from "../i18n/en";
import type { AgreementState, Language } from "../types";
import { WorkspaceHeader } from "./WorkspaceHeader";

interface WaitingRoomProps {
  state: AgreementState;
  t: Translations;
  onLanguageChange: (lang: Language) => Promise<void>;
  onGoHome: () => void;
  onPause: () => void;
  onRequestDelete: () => void;
}

export function WaitingRoom({
  state,
  t,
  onLanguageChange,
  onGoHome,
  onPause,
  onRequestDelete,
}: WaitingRoomProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(state.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable
    }
  };

  const extraCount = (state.my_additional_terms || []).length;

  return (
    <div className="z-ws-page">
      <WorkspaceHeader
        t={t}
        language={state.language}
        onGoHome={onGoHome}
        onLanguageChange={(next) => void onLanguageChange(next)}
        role={state.role}
        code={state.code}
        onPause={onPause}
        onRequestDelete={onRequestDelete}
      />

      <main className="z-ws-main">
        <div className="z-waiting-stage">
          <div>
            <div className="z-setup-eyebrow" style={{ justifyContent: "center" }}>
              <Clock size={14} style={{ verticalAlign: "-2px", marginRight: 6 }} aria-hidden="true" />
              {state.other_joined ? t.waitingJoined : t.waitingNotJoined}
            </div>
            <h1 className="z-setup-title">
              {t.waitingTitle}
              <span className="z-punct">.</span>
            </h1>
            <p className="z-setup-lead" style={{ marginInline: "auto" }}>
              {t.waitingNoPressure}
            </p>
          </div>

          <div className="z-sync-bridge" aria-hidden="true">
            <div className="z-sync-node done">
              <Check size={15} />
              <span>{state.role === "worker" ? t.roleWorker : t.roleEmployer}</span>
            </div>
            <div className="z-sync-thread" />
            <div
              className={`z-sync-node ${
                state.other_completed ? "done" : state.other_joined ? "active" : ""
              }`}
            >
              <Clock size={15} />
              <span>{state.other_role === "worker" ? t.roleWorker : t.roleEmployer}</span>
            </div>
          </div>

          <div className="z-pass-card">
            <div className="z-composer-label">{t.shareCodeLabel}</div>
            <div className="z-pass-code-row">
              <span className="z-pass-code">{state.code}</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleCopy}>
                {copied ? <Check size={16} /> : <Copy size={16} />}
                <span>{copied ? t.copied : t.copyCode}</span>
              </button>
            </div>
            <p className="muted-sm">{t.shareCodeHint}</p>
            <div className="z-wait-private-badge">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>
                {state.language === "hi"
                  ? `आपके ${state.my_answered_count}/7 मुख्य उत्तर${extraCount ? ` और ${extraCount} अतिरिक्त शर्तें` : ""} सुरक्षित हैं (दोनों के पूरा होने तक निजी)`
                  : `Your ${state.my_answered_count}/7 core answers${extraCount ? ` + ${extraCount} extra term(s)` : ""} are sealed until both finish`}
              </span>
            </div>
          </div>

          <ul className="z-waiting-list">
            <li className={state.other_joined ? "done" : ""}>
              {state.other_joined ? t.waitingJoined : t.waitingNotJoined}
            </li>
            <li className={state.other_completed ? "done" : ""}>
              {state.other_completed ? t.waitingOtherDone : t.waitingOtherPending}
            </li>
          </ul>

          <div className="inline-actions" style={{ justifyContent: "center" }}>
            <button type="button" className="btn btn-secondary" onClick={onPause}>
              <PauseCircle size={17} aria-hidden="true" />
              <span>{t.pauseBtn}</span>
            </button>
            <button type="button" className="btn btn-danger-outline" onClick={onRequestDelete}>
              <Trash2 size={17} aria-hidden="true" />
              <span>{t.stopDeleteBtn}</span>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
