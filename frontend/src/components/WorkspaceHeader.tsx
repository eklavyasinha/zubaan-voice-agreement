import { useState } from "react";
import { ArrowLeft, Check, Copy, FileText, PauseCircle, Scale, Trash2 } from "lucide-react";
import type { Translations } from "../i18n/en";
import type { Language, Role } from "../types";

interface WorkspaceHeaderProps {
  t: Translations;
  language: Language;
  onLanguageChange?: (lang: Language) => void;
  onGoHome?: () => void;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  role?: Role | null;
  code?: string;
  isDemo?: boolean;
  disclosureAllowed?: boolean;
  recordViewMode?: "comparison" | "record";
  onSwitchRecordView?: (mode: "comparison" | "record") => void;
  onPause?: () => void;
  onRequestDelete?: () => void;
}

export function WorkspaceHeader({
  t,
  language,
  onLanguageChange,
  onGoHome,
  onBack,
  backLabel,
  backDisabled = false,
  role,
  code,
  isDemo = false,
  disclosureAllowed = false,
  recordViewMode,
  onSwitchRecordView,
  onPause,
  onRequestDelete,
}: WorkspaceHeaderProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable
    }
  };

  return (
    <header className="z-ws-header">
      <div className="z-ws-header-inner">
        <div className="z-ws-header-left">
          {onGoHome ? (
            <button
              type="button"
              className="z-wordmark-btn"
              onClick={onGoHome}
              title={t.navHomeTitle}
              aria-label={t.navHomeTitle}
            >
              <span className="z-wordmark-dot" aria-hidden="true" />
              <span>{t.brand}</span>
            </button>
          ) : (
            <div className="z-wordmark-dark">
              <span className="z-wordmark-dot" aria-hidden="true" />
              <span>{t.brand}</span>
            </div>
          )}

          {onBack && (
            <button
              type="button"
              className="z-pill-back"
              onClick={onBack}
              disabled={backDisabled}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              <span>{backLabel || t.back}</span>
            </button>
          )}

          {(role || code || isDemo) && (
            <div className="z-ws-meta-pills">
              {(role || code) && (
                <div className="z-meta-chip">
                  {role && (
                    <span>
                      {role === "worker"
                        ? language === "hi"
                          ? "कामगार"
                          : "Worker"
                        : language === "hi"
                        ? "नियोक्ता"
                        : "Employer"}
                    </span>
                  )}
                  {role && code && <span aria-hidden="true">·</span>}
                  {code && (
                    <button
                      type="button"
                      className="z-meta-copy-trigger"
                      onClick={handleCopy}
                      title={t.shareCodeLabel}
                      aria-label={`${t.copyCode} #${code}`}
                    >
                      <span className="z-mono">#{code}</span>
                      {copied ? (
                        <Check size={13} className="text-confirmed" aria-hidden="true" />
                      ) : (
                        <Copy size={13} aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>
              )}
              {isDemo && <span className="z-meta-chip z-meta-chip-amber">{t.summaryDemoBadge}</span>}
            </div>
          )}
        </div>

        <div className="z-ws-header-right">
          {disclosureAllowed && onSwitchRecordView && (
            <div className="z-record-switcher" role="navigation" aria-label={t.navRecordLabel}>
              <button
                type="button"
                className={`z-rec-tab ${recordViewMode === "comparison" ? "active" : ""}`}
                onClick={() => onSwitchRecordView("comparison")}
              >
                <Scale size={14} aria-hidden="true" />
                <span>{t.navComparisonLabel}</span>
              </button>
              <button
                type="button"
                className={`z-rec-tab ${recordViewMode === "record" ? "active" : ""}`}
                onClick={() => onSwitchRecordView("record")}
              >
                <FileText size={14} aria-hidden="true" />
                <span>{t.navRecordLabel}</span>
              </button>
            </div>
          )}

          {onLanguageChange && (
            <div className="lang-toggle lang-toggle-paper" role="group" aria-label={t.chooseLanguage}>
              <button
                type="button"
                className={`lang-pill ${language === "en" ? "active" : ""}`}
                aria-label="English"
                onClick={() => onLanguageChange("en")}
              >
                EN
              </button>
              <button
                type="button"
                className={`lang-pill ${language === "hi" ? "active" : ""}`}
                aria-label="हिन्दी"
                onClick={() => onLanguageChange("hi")}
              >
                हिन्दी
              </button>
            </div>
          )}

          {onPause && (
            <button type="button" className="z-header-action-pill" onClick={onPause}>
              <PauseCircle size={15} aria-hidden="true" />
              <span>{t.pauseBtn}</span>
            </button>
          )}

          {onRequestDelete && (
            <button
              type="button"
              className="z-header-action-pill danger"
              onClick={onRequestDelete}
            >
              <Trash2 size={15} aria-hidden="true" />
              <span>{t.stopDeleteBtn}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
