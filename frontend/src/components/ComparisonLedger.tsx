import { useState } from "react";
import { Check, ExternalLink, FileText, Loader2, Mic, MicOff, Square, Volume2, X } from "lucide-react";
import { api } from "../api";
import { useSpeechSynthesis } from "../hooks/useSpeechSynthesis";
import { useVoiceCapture } from "../hooks/useVoiceCapture";
import type { Translations } from "../i18n/en";
import type {
  AdditionalComparisonRow,
  AgreementState,
  Capabilities,
  ComparisonTermRow,
  ExtractionResponse,
  Language,
  TermKey,
} from "../types";
import { ConfirmModal } from "./ConfirmDeleteModal";
import { StatusBadge } from "./StatusBadge";
import { WorkspaceHeader } from "./WorkspaceHeader";

interface ComparisonLedgerProps {
  state: AgreementState;
  token: string;
  capabilities?: Capabilities | null;
  t: Translations;
  onStateChange: (next: AgreementState) => void;
  onLanguageChange: (lang: Language) => Promise<void>;
  onGoHome: () => void;
  onPause: () => void;
  onRequestDelete: () => void;
  onSwitchDemoRole?: (role: "worker" | "employer") => void;
  onOpenOtherDemoTab?: () => void;
  onViewSummary: () => void;
}

export function ComparisonLedger({
  state,
  token,
  capabilities,
  t,
  onStateChange,
  onLanguageChange,
  onGoHome,
  onPause,
  onRequestDelete,
  onSwitchDemoRole,
  onOpenOtherDemoTab,
  onViewSummary,
}: ComparisonLedgerProps) {
  const lang = state.language;
  const rows = state.comparison_terms || [];
  const additionalRows = state.comparison_additional_terms || [];

  const [activeTermKey, setActiveTermKey] = useState<TermKey | null>(null);
  const [inputText, setInputText] = useState("");
  const [candidate, setCandidate] = useState<ExtractionResponse | null>(null);

  const [activeAddId, setActiveAddId] = useState<string | null>(null);
  const [addInputText, setAddInputText] = useState("");
  const [addCandidateText, setAddCandidateText] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showEndEarlyModal, setShowEndEarlyModal] = useState(false);

  const speechSynth = useSpeechSynthesis();
  const speechRec = useVoiceCapture({
    preferGeminiAudio: Boolean(capabilities?.speech_transcribe_available),
    suppressEcho: speechSynth.isSpeaking,
    silenceTimeoutMs: 8000,
  });
  const ledgerSpeechError = speechRec.errorKind ? t.speechErrors[speechRec.errorKind] : null;

  const handleExtractProposal = async (termKey: TermKey, text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await api.extractTerm(termKey, clean, lang, 1);
      if (res.classification !== "concrete" || !res.candidate_value) {
        setCandidate(null);
        setErrorMsg(lang === "hi" ? res.readback_hi : res.readback_en);
        return;
      }
      setCandidate(res);
      setActiveTermKey(termKey);
      speechSynth.speak(lang === "hi" ? res.readback_hi : res.readback_en, lang);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not parse input.");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitClarification = async (row: ComparisonTermRow) => {
    if (!candidate?.candidate_value) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated =
        row.state === "AWAITING_CORRECTION"
          ? await api.correctProposal(state.code, token, row.term_key, {
              proposal_version: row.proposal_version,
              action: "propose",
              value: candidate.candidate_value,
              explicit_confirmed: true,
            })
          : await api.clarifyTerm(state.code, token, row.term_key, {
              action: "propose",
              value: candidate.candidate_value,
              explicit_confirmed: true,
            });
      onStateChange(updated);
      setActiveTermKey(null);
      setCandidate(null);
      setInputText("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to submit proposal.");
    } finally {
      setBusy(false);
    }
  };

  const handleMarkNotAgreed = async (row: ComparisonTermRow) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated =
        row.state === "AWAITING_CORRECTION"
          ? await api.correctProposal(state.code, token, row.term_key, {
              proposal_version: row.proposal_version,
              action: "not_agreed",
              explicit_confirmed: false,
            })
          : await api.clarifyTerm(state.code, token, row.term_key, {
              action: "not_agreed",
              explicit_confirmed: false,
            });
      onStateChange(updated);
      setActiveTermKey(null);
      setCandidate(null);
      setInputText("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to mark Not Agreed.");
    } finally {
      setBusy(false);
    }
  };

  const handleProposalDecision = async (row: ComparisonTermRow, decision: "yes" | "no") => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await api.decideProposal(
        state.code,
        token,
        row.term_key,
        row.proposal_version,
        decision,
      );
      onStateChange(updated);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Decision failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleAdditionalDecision = async (row: AdditionalComparisonRow, decision: "yes" | "no") => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await api.decideAdditionalTerm(
        state.code,
        token,
        row.id,
        row.proposal_version,
        decision,
      );
      onStateChange(updated);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Decision failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAdditionalCorrection = async (row: AdditionalComparisonRow) => {
    if (!addCandidateText) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await api.correctAdditionalTerm(state.code, token, row.id, {
        proposal_version: row.proposal_version,
        action: "propose",
        proposed_text: addCandidateText,
        explicit_confirmed: true,
      });
      onStateChange(updated);
      setActiveAddId(null);
      setAddCandidateText(null);
      setAddInputText("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to submit correction.");
    } finally {
      setBusy(false);
    }
  };

  const handleAdditionalNotAgreed = async (row: AdditionalComparisonRow) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await api.correctAdditionalTerm(state.code, token, row.id, {
        proposal_version: row.proposal_version,
        action: "not_agreed",
        explicit_confirmed: false,
      });
      onStateChange(updated);
      setActiveAddId(null);
      setAddCandidateText(null);
      setAddInputText("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to mark Not Agreed.");
    } finally {
      setBusy(false);
    }
  };

  const handleEndEarly = async () => {
    setBusy(true);
    try {
      const updated = await api.endEarly(state.code, token);
      setShowEndEarlyModal(false);
      onStateChange(updated);
      onViewSummary();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not end session early.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="z-ws-page">
      <WorkspaceHeader
        t={t}
        language={lang}
        onGoHome={onGoHome}
        onLanguageChange={(next) => void onLanguageChange(next)}
        role={state.role}
        code={state.code}
        isDemo={state.is_demo}
        disclosureAllowed={state.disclosure_allowed}
        recordViewMode="comparison"
        onSwitchRecordView={(mode) => {
          if (mode === "record") onViewSummary();
        }}
        onPause={onPause}
        onRequestDelete={onRequestDelete}
      />

      <main className="z-ws-main">
        {state.is_demo && onSwitchDemoRole && (
          <div className="z-demo-strip">
            <span>{t.demoSwitchRole}</span>
            <div className="inline-actions">
              <button
                type="button"
                className={`btn btn-sm ${state.role === "worker" ? "btn-obsidian" : "btn-secondary"}`}
                onClick={() => onSwitchDemoRole("worker")}
              >
                {t.roleWorker}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${state.role === "employer" ? "btn-obsidian" : "btn-secondary"}`}
                onClick={() => onSwitchDemoRole("employer")}
              >
                {t.roleEmployer}
              </button>
              {onOpenOtherDemoTab && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenOtherDemoTab}>
                  <ExternalLink size={14} aria-hidden="true" />
                  <span>{t.demoOpenOtherTab}</span>
                </button>
              )}
            </div>
          </div>
        )}

        <div className="z-ledger-header-row">
          <div>
            <h1 className="z-setup-title">
              {t.ledgerTitle}
              <span className="z-punct">.</span>
            </h1>
            <p className="z-setup-lead" style={{ marginBottom: 0 }}>
              {t.ledgerSubtitle}
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onViewSummary}>
            <FileText size={15} aria-hidden="true" />
            <span>{t.navRecordLabel}</span>
          </button>
        </div>

        {(errorMsg || ledgerSpeechError) && (
          <div className="alert alert-rust" role="alert">
            {errorMsg || ledgerSpeechError}
          </div>
        )}

        <div className="z-ledger-list">
          {rows.map((row) => {
            const title = lang === "hi" ? row.title_hi : row.title_en;
            const wDisp = lang === "hi" ? row.worker_answer?.display_hi : row.worker_answer?.display_en;
            const eDisp = lang === "hi" ? row.employer_answer?.display_hi : row.employer_answer?.display_en;
            const propDisp = lang === "hi" ? row.proposed_display_hi : row.proposed_display_en;

            const myDecision = state.role === "worker" ? row.worker_decision : row.employer_decision;
            const otherDecision = state.role === "worker" ? row.employer_decision : row.worker_decision;
            const myClarification =
              state.role === "worker" ? row.worker_clarification : row.employer_clarification;
            const myCorrectionUsed =
              state.role === "worker" ? row.worker_correction_used : row.employer_correction_used;

            const needsClarification =
              row.state === "MISMATCH" || row.state === "VAGUE" || row.state === "MISSING";
            const needsCorrection = row.state === "AWAITING_CORRECTION";
            const isEditingThis = activeTermKey === row.term_key;

            return (
              <article key={row.term_key} className={`z-ledger-card state-${row.state.toLowerCase()}`}>
                <div className="z-ledger-card-top">
                  <div className="inline-actions">
                    <h2 className="z-ledger-term-title" style={{ margin: 0 }}>
                      {title}
                    </h2>
                    {row.comparison_status && row.comparison_status !== row.state && (
                      <StatusBadge status={row.comparison_status} t={t} />
                    )}
                  </div>
                  <StatusBadge status={row.state} t={t} />
                </div>

                <div className="z-ledger-pair">
                  <div className="z-ledger-side">
                    <div className="z-ledger-side-label">{t.colWorker}</div>
                    <div className="z-ledger-side-val">{wDisp || "—"}</div>
                  </div>
                  <div className="z-ledger-side">
                    <div className="z-ledger-side-label">{t.colEmployer}</div>
                    <div className="z-ledger-side-val">{eDisp || "—"}</div>
                  </div>
                </div>

                {row.state === "PROPOSED" && propDisp && (
                  <div className="z-proposal-drawer">
                    <div className="inline-actions" style={{ justifyContent: "space-between" }}>
                      <div>
                        <strong>
                          {t.proposalLabel} ({t.versionLabel}
                          {row.proposal_version}):
                        </strong>{" "}
                        <span>{propDisp}</span>
                      </div>
                      <button
                        type="button"
                        className="icon-btn-sm"
                        aria-label={t.repeatBtn}
                        onClick={() => speechSynth.speak(propDisp, lang)}
                      >
                        <Volume2 size={14} />
                      </button>
                    </div>

                    {(myDecision === "yes" || otherDecision === "yes") && (
                      <div className="inline-actions">
                        {myDecision === "yes" && <span className="z-pill-ok">{t.youConfirmed}</span>}
                        {otherDecision === "yes" && <span className="z-pill-ok">{t.otherConfirmed}</span>}
                      </div>
                    )}

                    {myDecision !== "yes" ? (
                      <div className="inline-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy}
                          onClick={() => void handleProposalDecision(row, "yes")}
                        >
                          <Check size={15} aria-hidden="true" />
                          <span>{t.confirmProposalBtn}</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          disabled={busy}
                          onClick={() => void handleProposalDecision(row, "no")}
                        >
                          <X size={15} aria-hidden="true" />
                          <span>{t.rejectProposalBtn}</span>
                        </button>
                      </div>
                    ) : (
                      <p className="muted-sm">{t.waitingOtherDecision}</p>
                    )}
                  </div>
                )}

                {(needsClarification || needsCorrection) && (
                  <div className="z-clarify-drawer">
                    <p className="muted-sm" style={{ color: "var(--ink)" }}>
                      {t.neutralClarification}
                    </p>

                    {needsClarification && myClarification && (
                      <p className="muted-sm">
                        {lang === "hi"
                          ? `आपका प्रस्ताव: ${myClarification.display_hi}. ${t.waitingOtherClarification}`
                          : `Your proposal: ${myClarification.display_en}. ${t.waitingOtherClarification}`}
                      </p>
                    )}

                    {(!needsClarification || !myClarification) && (!needsCorrection || !myCorrectionUsed) && (
                      <div className="stack-sm">
                        <div className="z-clarify-controls">
                          <input
                            type="text"
                            className="z-clarify-input"
                            placeholder={
                              row.term_key === "advance"
                                ? lang === "hi"
                                  ? "कोई नहीं / 5k मासिक"
                                  : "None / 5k monthly"
                                : lang === "hi"
                                ? "मान लिखें"
                                : "Type value"
                            }
                            value={isEditingThis ? inputText : ""}
                            onFocus={() => {
                              if (activeTermKey !== row.term_key) {
                                setActiveTermKey(row.term_key);
                                setInputText("");
                                setCandidate(null);
                              }
                            }}
                            onChange={(e) => {
                              setActiveTermKey(row.term_key);
                              setInputText(e.target.value);
                            }}
                          />
                          <button
                            type="button"
                            className={`btn btn-sm ${
                              speechRec.isListening && activeTermKey === row.term_key
                                ? "btn-saffron"
                                : "btn-secondary"
                            }`}
                            disabled={!speechRec.supported || busy || speechRec.isTranscribing}
                            aria-label={
                              speechRec.isListening && activeTermKey === row.term_key
                                ? t.listening
                                : t.speakPrompt
                            }
                            onClick={() => {
                              if (speechRec.isListening && activeTermKey === row.term_key) {
                                speechRec.stop();
                                return;
                              }
                              setActiveTermKey(row.term_key);
                              setCandidate(null);
                              const wasSpeaking = speechSynth.isSpeaking;
                              if (wasSpeaking) speechSynth.stop();
                              speechRec.start(
                                lang,
                                (spoken) => {
                                  setInputText(spoken);
                                  void handleExtractProposal(row.term_key, spoken);
                                },
                                { forceInterrupt: wasSpeaking },
                              );
                            }}
                          >
                            {speechRec.isTranscribing && activeTermKey === row.term_key ? (
                              <Loader2 size={15} className="spin" />
                            ) : speechRec.isListening && activeTermKey === row.term_key ? (
                              <Square size={14} fill="currentColor" />
                            ) : speechRec.supported ? (
                              <Mic size={15} />
                            ) : (
                              <MicOff size={15} />
                            )}
                          </button>
                          <button
                            type="button"
                            className="btn btn-obsidian btn-sm"
                            disabled={busy || !isEditingThis || !inputText.trim()}
                            onClick={() => void handleExtractProposal(row.term_key, inputText)}
                          >
                            {needsCorrection ? t.submitCorrectionBtn : t.proposeValueBtn}
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger-outline btn-sm"
                            disabled={busy}
                            onClick={() => void handleMarkNotAgreed(row)}
                          >
                            {t.markNotAgreedBtn}
                          </button>
                        </div>

                        {isEditingThis && candidate?.candidate_value && (
                          <div className="z-proposal-drawer">
                            <div>
                              <strong>{t.candidateLabel}:</strong>{" "}
                              {lang === "hi" ? candidate.display_hi : candidate.display_en}
                            </div>
                            <div className="inline-actions">
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busy}
                                onClick={() => void handleSubmitClarification(row)}
                              >
                                <Check size={15} aria-hidden="true" />
                                <span>{t.yesBtn}</span>
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={busy}
                                onClick={() => setCandidate(null)}
                              >
                                {t.noBtn}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {needsCorrection && myCorrectionUsed && (
                      <div className="inline-actions">
                        <span className="muted-sm">
                          {lang === "hi"
                            ? "आपने इस चक्र का एक सुधार उपयोग कर लिया है।"
                            : "You have used your one correction for this cycle."}
                        </span>
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          disabled={busy}
                          onClick={() => void handleMarkNotAgreed(row)}
                        >
                          {t.markNotAgreedBtn}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>

        {/* Optional Additional Terms Reviewed Neutrally */}
        {additionalRows.length > 0 && (
          <section className="z-additional-ledger-section">
            <h2 className="z-setup-title" style={{ fontSize: "clamp(1.4rem, 2.6vw, 2rem)", marginBottom: 14 }}>
              {t.additionalComparisonHeading}
              <span className="z-punct">.</span>
            </h2>
            <div className="z-ledger-list">
              {additionalRows.map((item) => {
                const myDecision = state.role === "worker" ? item.worker_decision : item.employer_decision;
                const otherDecision = state.role === "worker" ? item.employer_decision : item.worker_decision;
                const myCorrectionUsed =
                  state.role === "worker" ? item.worker_correction_used : item.employer_correction_used;
                const propText = item.proposed_text || item.text_raw;
                const isEditingAdd = activeAddId === item.id;

                return (
                  <article key={item.id} className={`z-ledger-card state-${item.state.toLowerCase()}`}>
                    <div className="z-ledger-card-top">
                      <div>
                        <span className="z-ledger-side-label">
                          {item.added_by === "worker" ? t.additionalProposedByWorker : t.additionalProposedByEmployer}
                        </span>
                        <h3 className="z-ledger-term-title" style={{ margin: "2px 0 0" }}>
                          {propText}
                        </h3>
                      </div>
                      <StatusBadge status={item.state} t={t} />
                    </div>

                    {item.state === "PROPOSED" && (
                      <div className="z-proposal-drawer">
                        <div className="inline-actions" style={{ justifyContent: "space-between" }}>
                          <div>
                            <strong>
                              {t.proposalLabel} ({t.versionLabel}
                              {item.proposal_version}):
                            </strong>{" "}
                            <span>{propText}</span>
                          </div>
                          <button
                            type="button"
                            className="icon-btn-sm"
                            aria-label={t.repeatBtn}
                            onClick={() => speechSynth.speak(propText, lang)}
                          >
                            <Volume2 size={14} />
                          </button>
                        </div>

                        {(myDecision === "yes" || otherDecision === "yes") && (
                          <div className="inline-actions">
                            {myDecision === "yes" && <span className="z-pill-ok">{t.youConfirmed}</span>}
                            {otherDecision === "yes" && <span className="z-pill-ok">{t.otherConfirmed}</span>}
                          </div>
                        )}

                        {myDecision !== "yes" ? (
                          <div className="inline-actions">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy}
                              onClick={() => void handleAdditionalDecision(item, "yes")}
                            >
                              <Check size={15} aria-hidden="true" />
                              <span>{t.confirmProposalBtn}</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              disabled={busy}
                              onClick={() => void handleAdditionalDecision(item, "no")}
                            >
                              <X size={15} aria-hidden="true" />
                              <span>{t.rejectProposalBtn}</span>
                            </button>
                          </div>
                        ) : (
                          <p className="muted-sm">{t.waitingOtherDecision}</p>
                        )}
                      </div>
                    )}

                    {item.state === "AWAITING_CORRECTION" && (
                      <div className="z-clarify-drawer">
                        {!myCorrectionUsed ? (
                          <div className="stack-sm">
                            <div className="z-clarify-controls">
                              <input
                                type="text"
                                className="z-clarify-input"
                                placeholder={t.additionalPlaceholder}
                                value={isEditingAdd ? addInputText : ""}
                                onFocus={() => {
                                  if (activeAddId !== item.id) {
                                    setActiveAddId(item.id);
                                    setAddInputText("");
                                    setAddCandidateText(null);
                                  }
                                }}
                                onChange={(e) => {
                                  setActiveAddId(item.id);
                                  setAddInputText(e.target.value);
                                }}
                              />
                              <button
                                type="button"
                                className="btn btn-obsidian btn-sm"
                                disabled={busy || !isEditingAdd || !addInputText.trim()}
                                onClick={() => {
                                  setAddCandidateText(addInputText.trim());
                                  speechSynth.speak(addInputText.trim(), lang);
                                }}
                              >
                                {t.submitCorrectionBtn}
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger-outline btn-sm"
                                disabled={busy}
                                onClick={() => void handleAdditionalNotAgreed(item)}
                              >
                                {t.markNotAgreedBtn}
                              </button>
                            </div>

                            {isEditingAdd && addCandidateText && (
                              <div className="z-proposal-drawer">
                                <div>
                                  <strong>{t.candidateLabel}:</strong> {addCandidateText}
                                </div>
                                <div className="inline-actions">
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    disabled={busy}
                                    onClick={() => void handleSubmitAdditionalCorrection(item)}
                                  >
                                    <Check size={15} aria-hidden="true" />
                                    <span>{t.yesBtn}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    disabled={busy}
                                    onClick={() => setAddCandidateText(null)}
                                  >
                                    {t.noBtn}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="inline-actions">
                            <span className="muted-sm">
                              {lang === "hi"
                                ? "आपने इस अतिरिक्त शर्त के लिए सुधार उपयोग कर लिया है।"
                                : "You have used your correction attempt for this extra term."}
                            </span>
                            <button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              disabled={busy}
                              onClick={() => void handleAdditionalNotAgreed(item)}
                            >
                              {t.markNotAgreedBtn}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        )}

        <div className="z-ledger-footer">
          {state.summary_available ? (
            <button type="button" className="btn btn-obsidian btn-pill-lg" onClick={onViewSummary}>
              {t.viewSummaryBtn}
            </button>
          ) : (
            <div className="inline-actions">
              <button type="button" className="btn btn-secondary" onClick={onViewSummary}>
                <FileText size={16} aria-hidden="true" />
                <span>{t.navRecordLabel}</span>
              </button>
              <button
                type="button"
                className="btn btn-danger-outline"
                onClick={() => setShowEndEarlyModal(true)}
              >
                {t.endEarlyBtn}
              </button>
            </div>
          )}
        </div>

        <ConfirmModal
          open={showEndEarlyModal}
          title={t.endEarlyConfirmTitle}
          body={t.endEarlyConfirmBody}
          confirmLabel={t.endEarlyBtn}
          cancelLabel={t.cancelBtn}
          danger={false}
          busy={busy}
          onConfirm={() => void handleEndEarly()}
          onCancel={() => setShowEndEarlyModal(false)}
        />
      </main>
    </div>
  );
}
