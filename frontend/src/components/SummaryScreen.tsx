import { useState } from "react";
import { ArrowLeft, Check, Copy, Printer, Scale, Volume2, VolumeX } from "lucide-react";
import { useSpeechSynthesis } from "../hooks/useSpeechSynthesis";
import type { Translations } from "../i18n/en";
import type { Language, Role, SummaryPayload } from "../types";
import { StatusBadge } from "./StatusBadge";
import { WorkspaceHeader } from "./WorkspaceHeader";

interface SummaryScreenProps {
  summary: SummaryPayload;
  isPreview?: boolean;
  disclosureAllowed?: boolean;
  role?: Role | null;
  language: Language;
  t: Translations;
  onLanguageChange: (lang: Language) => void;
  onGoHome: () => void;
  onBackToComparison?: () => void;
  onRequestDelete: () => void;
  onStartAnother: () => void;
}

export function SummaryScreen({
  summary,
  isPreview = false,
  disclosureAllowed = false,
  role,
  language,
  t,
  onLanguageChange,
  onGoHome,
  onBackToComparison,
  onRequestDelete,
  onStartAnother,
}: SummaryScreenProps) {
  const speechSynth = useSpeechSynthesis();
  const [copiedRecord, setCopiedRecord] = useState(false);

  const buildReadableSummary = () => {
    const header =
      language === "hi"
        ? `ज़ुबान रिकॉर्ड — कोड ${summary.agreement_code} (${summary.date_iso})। ${summary.counts.confirmed} पुष्ट, ${summary.counts.not_agreed} सहमति नहीं।`
        : `Zubaan Record — Code ${summary.agreement_code} (${summary.date_iso}). ${summary.counts.confirmed} confirmed, ${summary.counts.not_agreed} not agreed.`;
    const lines = summary.terms.map((item) => {
      const title = language === "hi" ? item.title_hi : item.title_en;
      const val = language === "hi" ? item.display_hi : item.display_en;
      return `${title}: ${val} [${item.summary_status}]`;
    });
    const extra = (summary.additional_terms || []).map((addItem) => {
      const label = language === "hi" ? "अतिरिक्त शर्त" : "Additional Term";
      return `${label}: ${addItem.text} [${addItem.summary_status}]`;
    });
    const disc = language === "hi" ? summary.disclaimer_hi : summary.disclaimer_en;
    return [header, ...lines, ...extra, disc].join("\n");
  };

  const handleCopyRecordText = async () => {
    try {
      await navigator.clipboard.writeText(buildReadableSummary());
      setCopiedRecord(true);
      window.setTimeout(() => setCopiedRecord(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const additionalItems = summary.additional_terms || [];

  return (
    <div className="z-ws-page">
      <WorkspaceHeader
        t={t}
        language={language}
        role={role}
        code={summary.agreement_code}
        isDemo={summary.is_demo}
        disclosureAllowed={disclosureAllowed}
        recordViewMode="record"
        onSwitchRecordView={(mode) => {
          if (mode === "comparison") onBackToComparison?.();
        }}
        onGoHome={onGoHome}
        onLanguageChange={onLanguageChange}
        onRequestDelete={onRequestDelete}
      />

      <main className="z-ws-main">
        <article className="z-folio-sheet">
          {(summary.is_demo || !summary.is_complete || isPreview) && (
            <div className="z-summary-badges">
              {summary.is_demo && <span className="badge badge-vague">{t.summaryDemoBadge}</span>}
              {isPreview ? (
                <span className="badge badge-proposed">{t.previewRecordBadge}</span>
              ) : (
                !summary.is_complete && (
                  <span className="badge badge-mismatch">{t.summaryIncompleteBadge}</span>
                )
              )}
            </div>
          )}

          <div className="z-summary-header">
            <div>
              <h1 className="z-setup-title" style={{ marginBottom: 8 }}>
                {t.summaryTitle}
                <span className="z-punct">.</span>
              </h1>
              <div className="z-summary-meta">
                <span>
                  <strong>{t.summaryCodeLabel}:</strong>{" "}
                  <span className="z-mono">{summary.agreement_code}</span>
                </span>
                <span>
                  <strong>{t.summaryDateLabel}:</strong> {summary.date_iso}
                </span>
              </div>
            </div>

            <div className="inline-actions z-no-print">
              {speechSynth.isSpeaking ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={speechSynth.stop}>
                  <VolumeX size={16} aria-hidden="true" />
                  <span>{t.interruptSpeech}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => speechSynth.speak(buildReadableSummary(), language)}
                >
                  <Volume2 size={16} aria-hidden="true" />
                  <span>{t.summaryReadAloud}</span>
                </button>
              )}

              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleCopyRecordText()}>
                {copiedRecord ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                <span>{copiedRecord ? t.copyRecordCopied : t.copyRecordTextBtn}</span>
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => window.print?.()}
              >
                <Printer size={15} aria-hidden="true" />
                <span>{t.printRecordBtn}</span>
              </button>
            </div>
          </div>

          <div className="z-summary-counts">
            <div className="z-count-pill z-count-confirmed">
              <strong>{summary.counts.confirmed}</strong> {t.summaryConfirmedCount}
            </div>
            <div className="z-count-pill z-count-not-agreed">
              <strong>{summary.counts.not_agreed}</strong> {t.summaryNotAgreedCount}
            </div>
            {summary.counts.unresolved > 0 && (
              <div className="z-count-pill z-count-unresolved">
                <strong>{summary.counts.unresolved}</strong> {t.summaryUnresolvedCount}
              </div>
            )}
          </div>

          <div className="z-summary-ledger">
            {summary.terms.map((item) => {
              const title = language === "hi" ? item.title_hi : item.title_en;
              const val = language === "hi" ? item.display_hi : item.display_en;
              const wDisp = language === "hi" ? item.worker_display_hi : item.worker_display_en;
              const eDisp = language === "hi" ? item.employer_display_hi : item.employer_display_en;
              const normNote =
                language === "hi" ? item.normalization_note_hi : item.normalization_note_en;

              return (
                <div key={item.term_key} className="z-summary-row">
                  <div className="z-summary-row-main">
                    <div>
                      <div className="z-ledger-side-label">{title}</div>
                      <div className="z-summary-row-value">{val}</div>
                      {normNote && <div className="norm-note">{normNote}</div>}
                      <div className="muted-sm">
                        {t.colWorker}: {wDisp} · {t.colEmployer}: {eDisp}
                      </div>
                    </div>
                    <StatusBadge status={item.summary_status} t={t} />
                  </div>
                </div>
              );
            })}
          </div>

          {additionalItems.length > 0 && (
            <div style={{ marginTop: 22 }}>
              <div className="z-ledger-side-label" style={{ marginBottom: 10 }}>
                {t.additionalSummaryHeading}
              </div>
              <div className="z-summary-ledger">
                {additionalItems.map((addItem) => (
                  <div key={addItem.id} className="z-summary-row">
                    <div className="z-summary-row-main">
                      <div>
                        <div className="z-ledger-side-label">
                          {addItem.added_by === "worker"
                            ? t.additionalProposedByWorker
                            : t.additionalProposedByEmployer}
                        </div>
                        <div className="z-summary-row-value">{addItem.text}</div>
                      </div>
                      <StatusBadge status={addItem.summary_status} t={t} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="z-disclaimer-box">
            <Scale size={20} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
            <div>
              <p className="z-disclaimer-primary">{summary.disclaimer_en}</p>
              <p className="z-disclaimer-secondary">{summary.disclaimer_hi}</p>
            </div>
          </div>

          <div className="z-summary-actions z-no-print">
            {disclosureAllowed && onBackToComparison && (
              <button type="button" className="btn btn-secondary btn-pill-lg" onClick={onBackToComparison}>
                <ArrowLeft size={17} aria-hidden="true" />
                <span>{t.backToComparisonBtn}</span>
              </button>
            )}
            <button type="button" className="btn btn-obsidian btn-pill-lg" onClick={onStartAnother}>
              {t.startAnotherBtn}
            </button>
          </div>
        </article>
      </main>
    </div>
  );
}
