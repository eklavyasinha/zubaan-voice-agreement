import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Loader2,
  Mic,
  MicOff,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api } from "../api";
import { useSpeechSynthesis, type SpeechPlaybackOutcome } from "../hooks/useSpeechSynthesis";
import { useVoiceCapture } from "../hooks/useVoiceCapture";
import type { Translations } from "../i18n/en";
import type {
  AgreementState,
  Capabilities,
  ExtractionResponse,
  Language,
  QuestionsBundle,
  TermKey,
} from "../types";
import { WorkspaceHeader } from "./WorkspaceHeader";

interface VoiceSessionProps {
  state: AgreementState;
  token: string;
  questions: QuestionsBundle;
  capabilities: Capabilities | null;
  t: Translations;
  onStateChange: (next: AgreementState) => void;
  onLanguageChange: (lang: Language) => Promise<void>;
  onGoHome: () => void;
  onPause: () => void;
  onRequestDelete: () => void;
}

const TERM_ORDER: TermKey[] = [
  "salary",
  "hours",
  "weekly_off",
  "paid_leave",
  "duties",
  "advance",
  "notice_period",
];

type PhaseMode = "core" | "additional";

export function VoiceSession({
  state,
  token,
  questions,
  capabilities,
  t,
  onStateChange,
  onLanguageChange,
  onGoHome,
  onPause,
  onRequestDelete,
}: VoiceSessionProps) {
  const firstUnanswered = TERM_ORDER.findIndex((k) => state.my_terms[k] === null);
  const [phaseMode, setPhaseMode] = useState<PhaseMode>(firstUnanswered >= 0 ? "core" : "additional");
  const [termIndex, setTermIndex] = useState<number>(firstUnanswered >= 0 ? firstUnanswered : 0);

  const [typedInput, setTypedInput] = useState("");
  const [confirmTypedInput, setConfirmTypedInput] = useState("");
  const [transientTranscript, setTransientTranscript] = useState("");
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [extraction, setExtraction] = useState<ExtractionResponse | null>(null);
  const [additionalCandidate, setAdditionalCandidate] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [rejectionCount, setRejectionCount] = useState(0);
  const [offTopicCount, setOffTopicCount] = useState(0);
  const [silencePrompted, setSilencePrompted] = useState(false);
  const [zeroConfirmChecked, setZeroConfirmChecked] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [autoplayWarning, setAutoplayWarning] = useState(false);

  const lang = state.language;
  const currentQuestion = questions.terms[termIndex] || questions.terms[0];
  const currentKey = currentQuestion.term_key;
  const myAdditionalTerms = state.my_additional_terms || [];

  const typedInputRef = useRef<HTMLInputElement | null>(null);
  const echoGuardTimerRef = useRef<number | null>(null);
  const spokenTurnRef = useRef<string>("");

  const speechSynth = useSpeechSynthesis();
  const speechRec = useVoiceCapture({
    preferGeminiAudio: Boolean(capabilities?.speech_transcribe_available),
    suppressEcho: speechSynth.isSpeaking,
    silenceTimeoutMs: 9500,
    onSilence: () => {
      setSilencePrompted(true);
      speechSynth.speak(questions.silence_prompt, lang);
    },
  });

  const awaitingConfirmation =
    (phaseMode === "core" &&
      Boolean(extraction && extraction.classification === "concrete" && extraction.candidate_value)) ||
    (phaseMode === "additional" && Boolean(additionalCandidate));

  const refs = useRef({
    runTranscript: (_text: string) => {},
    micGranted: false,
    awaitingConfirm: false,
    zeroConfirmRequired: false,
    zeroChecked: false,
    isBusy: false,
  });
  refs.current.micGranted = speechRec.micPermissionGranted;
  refs.current.awaitingConfirm = awaitingConfirmation;
  refs.current.zeroConfirmRequired = Boolean(extraction?.requires_explicit_zero_confirm);
  refs.current.zeroChecked = zeroConfirmChecked;
  refs.current.isBusy = processing || speechRec.isTranscribing || saving;

  const clearEchoGuard = useCallback(() => {
    if (echoGuardTimerRef.current !== null) {
      window.clearTimeout(echoGuardTimerRef.current);
      echoGuardTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearEchoGuard();
    };
  }, [clearEchoGuard]);

  const scheduleAutoMicAfterSpeech = useCallback(
    (outcome: SpeechPlaybackOutcome) => {
      clearEchoGuard();
      if (outcome.blocked) {
        setAutoplayWarning(true);
        return;
      }
      setAutoplayWarning(false);

      // Only auto-start listening if participant has ALREADY granted microphone permission
      // and speaker echo has cleared cleanly. Never pretend mic started otherwise.
      if (!outcome.started || !refs.current.micGranted || refs.current.isBusy) {
        return;
      }
      if (refs.current.zeroConfirmRequired && !refs.current.zeroChecked) {
        return;
      }

      echoGuardTimerRef.current = window.setTimeout(() => {
        if (refs.current.isBusy || !refs.current.micGranted) return;
        speechRec.start(lang, (finalText) => refs.current.runTranscript(finalText), {
          forceInterrupt: false,
          isRetry: false,
        });
      }, 340);
    },
    [clearEchoGuard, lang, speechRec],
  );

  const resetTermTurnState = useCallback(() => {
    clearEchoGuard();
    setTypedInput("");
    setConfirmTypedInput("");
    setTransientTranscript("");
    setExtraction(null);
    setAdditionalCandidate(null);
    setAttempts(0);
    setRejectionCount(0);
    setOffTopicCount(0);
    setSilencePrompted(false);
    setZeroConfirmChecked(false);
    setFeedbackMsg(null);
    setAutoplayWarning(false);
    speechRec.clearError();
  }, [clearEchoGuard, speechRec]);

  // Guaranteed question lifecycle when switching term / additional phase / language
  const activePromptText =
    phaseMode === "additional" ? t.additionalPhaseQuestion : currentQuestion.prompt;
  const activeMarker = `${phaseMode}:${phaseMode === "additional" ? "extra" : currentKey}:${lang}`;

  useEffect(() => {
    if (spokenTurnRef.current !== activeMarker) {
      spokenTurnRef.current = activeMarker;
      clearEchoGuard();
      speechRec.cancel();
      speechSynth.speak(activePromptText, lang, (outcome) => {
        scheduleAutoMicAfterSpeech(outcome);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMarker]);

  const advanceOrEnterAdditional = async () => {
    if (termIndex < TERM_ORDER.length - 1) {
      resetTermTurnState();
      setTermIndex((i) => i + 1);
      return;
    }
    resetTermTurnState();
    setPhaseMode("additional");
  };

  const handleCompleteCollection = async () => {
    clearEchoGuard();
    speechRec.cancel();
    speechSynth.stop();
    setSaving(true);
    try {
      const completed = await api.completeCollection(state.code, token);
      onStateChange(completed);
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : "Failed to complete collection.");
    } finally {
      setSaving(false);
    }
  };

  const handleMissingFallback = async (reason: string, attemptCount: number) => {
    clearEchoGuard();
    speechRec.cancel();
    setSaving(true);
    try {
      const updated = await api.submitTerm(state.code, token, {
        term_key: currentKey,
        status: "missing",
        value: null,
        missing_reason: reason,
        attempts: attemptCount,
        explicit_confirmed: false,
      });
      onStateChange(updated);
      await advanceOrEnterAdditional();
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : "Could not save missing term.");
    } finally {
      setSaving(false);
    }
  };

  const runCoreExtraction = async (utterance: string) => {
    const clean = utterance.trim();
    if (!clean) return;
    clearEchoGuard();
    setSilencePrompted(false);
    setFeedbackMsg(null);
    setZeroConfirmChecked(false);
    setConfirmTypedInput("");
    setTransientTranscript(clean);
    setProcessing(true);

    const nextAttempt = attempts + 1;
    const effectiveAttempt = rejectionCount >= 2 ? Math.max(nextAttempt, 3) : nextAttempt;

    try {
      const res = await api.extractTerm(currentKey, clean, lang, effectiveAttempt);
      setAttempts(nextAttempt);

      if (res.classification === "concrete") {
        setExtraction(res);
        setTypedInput("");
        const rb = lang === "hi" ? res.readback_hi : res.readback_en;
        speechSynth.speak(rb, lang, (outcome) => {
          scheduleAutoMicAfterSpeech(outcome);
        });
        return;
      }

      if (res.classification === "vague") {
        setExtraction(res);
        const rb = lang === "hi" ? res.readback_hi : res.readback_en;
        speechSynth.speak(rb, lang);
        return;
      }

      if (res.classification === "off_topic") {
        const nextOff = offTopicCount + 1;
        setOffTopicCount(nextOff);
        if (nextOff >= 2 || nextAttempt >= 3) {
          await handleMissingFallback("off_topic_unresolved", nextAttempt);
          return;
        }
        setExtraction(res);
        setFeedbackMsg(questions.off_topic_redirect);
        speechSynth.speak(questions.off_topic_redirect, lang, (outcome) => {
          scheduleAutoMicAfterSpeech(outcome);
        });
        return;
      }

      if (nextAttempt >= 3) {
        await handleMissingFallback("three_unsuccessful_attempts", nextAttempt);
        return;
      }
      setExtraction(res);
      const rb = lang === "hi" ? res.readback_hi : res.readback_en;
      setFeedbackMsg(rb);
      speechSynth.speak(rb, lang, (outcome) => {
        scheduleAutoMicAfterSpeech(outcome);
      });
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : "Extraction failed.");
    } finally {
      setProcessing(false);
    }
  };

  const prepareAdditionalCandidate = (rawText: string) => {
    const clean = rawText.replace(/\s+/g, " ").trim();
    if (!clean) return;
    clearEchoGuard();
    setSilencePrompted(false);
    setFeedbackMsg(null);
    setConfirmTypedInput("");
    setTransientTranscript(clean);
    setAdditionalCandidate(clean);
    setTypedInput("");
    const rb =
      lang === "hi"
        ? `मैंने अतिरिक्त शर्त नोट की है: ${clean}। क्या आप इसे जोड़ना चाहते हैं?`
        : `I noted this extra term: ${clean}. Should I add it?`;
    speechSynth.speak(rb, lang, (outcome) => {
      scheduleAutoMicAfterSpeech(outcome);
    });
  };

  const handleConfirmConcrete = async (overrideExtraction?: ExtractionResponse) => {
    const target = overrideExtraction || extraction;
    if (!target?.candidate_value) return;
    if (target.requires_explicit_zero_confirm && !zeroConfirmChecked) {
      setFeedbackMsg(t.zeroSalaryWarning);
      return;
    }
    clearEchoGuard();
    speechRec.cancel();
    speechSynth.stop();
    setSaving(true);
    try {
      const updated = await api.submitTerm(state.code, token, {
        term_key: currentKey,
        status: "concrete",
        value: target.candidate_value,
        attempts: Math.max(1, attempts),
        explicit_confirmed: true,
      });
      onStateChange(updated);
      await advanceOrEnterAdditional();
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : "Could not save term.");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmAdditional = async () => {
    if (!additionalCandidate) return;
    clearEchoGuard();
    speechRec.cancel();
    speechSynth.stop();
    setSaving(true);
    try {
      const updated = await api.addAdditionalTerm(state.code, token, {
        text: additionalCandidate,
        language: lang,
        explicit_confirmed: true,
      });
      onStateChange(updated);
      setAdditionalCandidate(null);
      setTransientTranscript("");
      setConfirmTypedInput("");
      setFeedbackMsg(
        lang === "hi"
          ? "अतिरिक्त शर्त जोड़ दी गई है। आप चाहें तो एक और शर्त जोड़ें या आगे बढ़ें।"
          : "Additional term saved. You can add another item or finish.",
      );
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : "Could not add extra term.");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAsVague = async () => {
    clearEchoGuard();
    speechRec.cancel();
    setSaving(true);
    try {
      const updated = await api.submitTerm(state.code, token, {
        term_key: currentKey,
        status: "vague",
        value: null,
        vague_code: "participant_unclear",
        attempts: Math.max(1, attempts),
        explicit_confirmed: false,
      });
      onStateChange(updated);
      await advanceOrEnterAdditional();
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : "Could not save unclear term.");
    } finally {
      setSaving(false);
    }
  };

  const handleRejectReadback = async () => {
    clearEchoGuard();
    speechSynth.stop();
    if (phaseMode === "additional") {
      setAdditionalCandidate(null);
      setConfirmTypedInput("");
      const msg =
        lang === "hi"
          ? "ठीक है, कृपया अतिरिक्त शर्त फिर से बोलें या लिखें।"
          : "Okay, please state or type the additional term again.";
      setFeedbackMsg(msg);
      speechSynth.speak(msg, lang, (outcome) => scheduleAutoMicAfterSpeech(outcome));
      return;
    }

    const nextReject = rejectionCount + 1;
    setRejectionCount(nextReject);
    setExtraction(null);
    setZeroConfirmChecked(false);
    setConfirmTypedInput("");

    if (nextReject >= 3 || attempts >= 3) {
      await handleMissingFallback("rejected_three_attempts", attempts);
      return;
    }

    const msg =
      nextReject >= 2
        ? lang === "hi"
          ? "ठीक है। कृपया इस बार संख्या या उत्तर साफ बोलें या टाइप करें — मैं अंकों में दोहराऊँगा।"
          : "Okay. Please speak or type the answer clearly once more — I will read digits back carefully."
        : lang === "hi"
        ? "ठीक है, कृपया अपना उत्तर फिर से बताएं।"
        : "Okay, please repeat or type your answer again.";
    setFeedbackMsg(msg);
    speechSynth.speak(msg, lang, (outcome) => scheduleAutoMicAfterSpeech(outcome));
  };

  // Dedicated Confirmation / Correction Interpreter (Priority 5)
  const runConfirmationInterpreter = async (utterance: string) => {
    const clean = utterance.trim();
    if (!clean) return;
    clearEchoGuard();
    setSilencePrompted(false);
    setFeedbackMsg(null);
    setProcessing(true);

    try {
      const res = await api.interpretConfirmation(
        phaseMode === "additional" ? "additional" : currentKey,
        clean,
        lang,
      );

      if (res.intent === "affirm") {
        setProcessing(false);
        if (phaseMode === "additional") {
          await handleConfirmAdditional();
        } else {
          await handleConfirmConcrete();
        }
        return;
      }

      if (res.intent === "repeat") {
        setProcessing(false);
        const repeatText =
          phaseMode === "additional" && additionalCandidate
            ? lang === "hi"
              ? `मैंने अतिरिक्त शर्त नोट की है: ${additionalCandidate}। क्या आप इसे जोड़ना चाहते हैं?`
              : `I noted this extra term: ${additionalCandidate}. Should I add it?`
            : extraction
            ? lang === "hi"
              ? extraction.readback_hi
              : extraction.readback_en
            : activePromptText;
        speechSynth.speak(repeatText, lang, (outcome) => scheduleAutoMicAfterSpeech(outcome));
        return;
      }

      if (res.intent === "reject") {
        setProcessing(false);
        await handleRejectReadback();
        return;
      }

      if (res.intent === "correction") {
        const nextUtterance = (res.corrected_utterance || clean).trim();
        setProcessing(false);
        if (phaseMode === "additional") {
          prepareAdditionalCandidate(nextUtterance);
        } else {
          setExtraction(null);
          await runCoreExtraction(nextUtterance);
        }
        return;
      }

      // Unclear confirmation -> NEVER guess agreement
      setProcessing(false);
      setFeedbackMsg(t.confirmUnclearFeedback);
      speechSynth.speak(t.confirmUnclearFeedback, lang, (outcome) => scheduleAutoMicAfterSpeech(outcome));
    } catch (err) {
      setProcessing(false);
      setFeedbackMsg(err instanceof Error ? err.message : "Could not interpret confirmation.");
    }
  };

  refs.current.runTranscript = (spoken: string) => {
    if (refs.current.awaitingConfirm) {
      void runConfirmationInterpreter(spoken);
    } else if (phaseMode === "additional") {
      prepareAdditionalCandidate(spoken);
    } else {
      void runCoreExtraction(spoken);
    }
  };

  const startVoiceCapture = (isRetry = false) => {
    clearEchoGuard();
    if (speechRec.isListening) {
      speechRec.stop();
      return;
    }
    if (speechRec.isConnecting || speechRec.isTranscribing) {
      speechRec.cancel();
      return;
    }
    const wasSpeaking = speechSynth.isSpeaking;
    if (wasSpeaking) {
      speechSynth.stop();
    }
    setSilencePrompted(false);
    speechRec.start(
      lang,
      (finalText) => refs.current.runTranscript(finalText),
      { forceInterrupt: wasSpeaking, isRetry },
    );
  };

  const hindiVoiceMissing = lang === "hi" && !speechSynth.hasVoiceForLanguage("hi");
  const speechErrorMessage = speechRec.errorKind ? t.speechErrors[speechRec.errorKind] : null;
  const showVagueCard =
    phaseMode === "core" && extraction && extraction.classification === "vague";
  const fallbackHighlighted = !speechRec.supported || Boolean(speechRec.errorKind);
  const isBusy = processing || speechRec.isTranscribing || saving;

  const orbStatusLabel = speechRec.isTranscribing
    ? t.transcribingMic
    : processing
    ? t.processing
    : speechRec.isConnecting
    ? t.connectingMic
    : speechRec.isListening
    ? awaitingConfirmation
      ? t.autoMicAfterReadback
      : speechRec.activeEngine === "gemini_mic"
      ? t.tapToFinishSpeech
      : t.listening
    : speechSynth.isSpeaking
    ? t.speaking
    : awaitingConfirmation
    ? t.speakConfirmationPrompt
    : speechRec.supported
    ? speechRec.micPermissionGranted
      ? t.voiceOrbReadyGemini
      : t.autoMicGrantHint
    : t.typedFallbackTitle;

  const myCompletedSummaryCount = TERM_ORDER.filter((k) => state.my_terms[k] !== null).length;

  return (
    <div className="z-ws-page z-voice-page">
      <WorkspaceHeader
        t={t}
        language={lang}
        onLanguageChange={(next) => void onLanguageChange(next)}
        onGoHome={onGoHome}
        role={state.role}
        code={state.code}
        onPause={() => {
          clearEchoGuard();
          speechRec.cancel();
          speechSynth.stop();
          onPause();
        }}
        onRequestDelete={() => {
          clearEchoGuard();
          speechRec.cancel();
          speechSynth.stop();
          onRequestDelete();
        }}
      />

      <main className="z-ws-main z-voice-shell">
        <div className="z-voice-layout">
          {/* Top Progress & Captured Private Summary Strip */}
          <div className="z-voice-topbar-info">
            <div className="z-voice-progress-group">
              <span className="z-progress-label">
                {phaseMode === "additional"
                  ? `${t.additionalPhaseKicker} · ${myCompletedSummaryCount}/7`
                  : `${t.termProgress} ${termIndex + 1} ${t.of} ${TERM_ORDER.length}`}
              </span>
              <div className="z-step-bars" role="tablist" aria-label={t.sevenTermsHeading}>
                {TERM_ORDER.map((k, idx) => {
                  const ans = state.my_terms[k];
                  const isCur = phaseMode === "core" && idx === termIndex;
                  const qItem = questions.terms[idx];
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`z-step-pill ${isCur ? "current" : ans ? "answered" : ""}`}
                      onClick={() => {
                        if (isBusy) return;
                        resetTermTurnState();
                        setPhaseMode("core");
                        setTermIndex(idx);
                      }}
                      title={qItem?.title}
                    >
                      <span>0{idx + 1}</span>
                      {ans?.status === "concrete" && <Check size={11} aria-hidden="true" />}
                    </button>
                  );
                })}
                <button
                  type="button"
                  className={`z-step-pill ${phaseMode === "additional" ? "current" : myAdditionalTerms.length > 0 ? "answered" : ""}`}
                  onClick={() => {
                    if (isBusy) return;
                    resetTermTurnState();
                    setPhaseMode("additional");
                  }}
                >
                  <PlusCircle size={12} aria-hidden="true" />
                  <span>{myAdditionalTerms.length}</span>
                </button>
              </div>
            </div>

            {capabilities && (
              <div className="z-ai-whisper-chip">
                <span className={`z-ai-dot-sm ${capabilities.ai_available ? "on" : ""}`} aria-hidden="true" />
                <span>
                  {capabilities.speech_transcribe_available
                    ? t.aiTranscribeBadge
                    : capabilities.ai_available
                    ? t.aiChipActive
                    : t.aiChipFallback}
                </span>
              </div>
            )}
          </div>

          <div className="z-voice-grid">
            {/* Primary Open Acoustic Stage */}
            <div className="z-voice-sanctuary">
              <div className="z-voice-prompt-header">
                <div className="z-term-kicker">
                  {phaseMode === "additional" ? t.additionalPhaseKicker : currentQuestion.title}
                </div>
                <h1 className="z-voice-question">{activePromptText}</h1>
                <p className="z-voice-hint">
                  {phaseMode === "additional" ? t.additionalPhaseHint : currentQuestion.hint}
                </p>
              </div>

              {(autoplayWarning || speechSynth.autoplayBlocked) && (
                <div className="z-autoplay-banner" role="status">
                  <span>{t.autoPlayBlockedHint}</span>
                  <button
                    type="button"
                    className="btn btn-saffron btn-sm"
                    onClick={() => {
                      setAutoplayWarning(false);
                      speechSynth.speak(activePromptText, lang, (o) => scheduleAutoMicAfterSpeech(o));
                    }}
                  >
                    <Volume2 size={14} aria-hidden="true" />
                    <span>{t.repeatBtn}</span>
                  </button>
                </div>
              )}

              {/* Modern Sculptural Acoustic Orb */}
              <section className="z-orb-sanctuary" aria-label={t.speakPrompt}>
                <div
                  className={`z-orb-ambient-ring ${speechRec.isListening ? "listening" : ""} ${
                    speechSynth.isSpeaking ? "speaking" : ""
                  }`}
                >
                  {speechRec.isListening && speechRec.activeEngine === "gemini_mic" && (
                    <div
                      className="z-orb-live-meter"
                      aria-hidden="true"
                      style={{
                        transform: `scale(${(1 + speechRec.audioLevel * 0.45).toFixed(3)})`,
                        opacity: Math.min(1, 0.25 + speechRec.audioLevel * 0.75),
                      }}
                    />
                  )}

                  <button
                    type="button"
                    className={`z-orb-btn ${speechRec.isListening ? "listening" : ""} ${
                      awaitingConfirmation ? "confirming" : ""
                    }`}
                    onClick={() => startVoiceCapture(false)}
                    disabled={!speechRec.supported || isBusy}
                    aria-label={speechRec.isListening ? t.listening : t.speakPrompt}
                  >
                    {processing || speechRec.isTranscribing ? (
                      <Loader2 size={34} className="spin" aria-hidden="true" />
                    ) : speechRec.isListening && speechRec.activeEngine === "gemini_mic" ? (
                      <Square size={26} fill="currentColor" aria-hidden="true" />
                    ) : speechRec.supported ? (
                      <Mic size={34} aria-hidden="true" />
                    ) : (
                      <MicOff size={34} aria-hidden="true" />
                    )}
                  </button>
                </div>

                {/* Real Waveform / TTS Bars (Flat/Hidden cleanly when neither listening nor speaking) */}
                {(speechRec.isListening || speechSynth.isSpeaking) && (
                  <div
                    className={`z-waveform-meter ${speechSynth.isSpeaking ? "tts-active" : "mic-active"}`}
                    aria-hidden="true"
                  >
                    {speechRec.waveformBars.map((level, i) => (
                      <span
                        key={i}
                        style={
                          speechRec.isListening && speechRec.activeEngine === "gemini_mic"
                            ? { height: `${Math.round(8 + level * 26)}px` }
                            : undefined
                        }
                      />
                    ))}
                  </div>
                )}

                <div>
                  <div className="z-orb-status" aria-live="polite">
                    {orbStatusLabel}
                  </div>
                  <p className="z-orb-sub">{t.voiceReadySub}</p>
                </div>

                {speechRec.interimTranscript && (
                  <div className="z-interim-stream" aria-live="polite">
                    {speechRec.interimTranscript}
                  </div>
                )}

                <div className="z-orb-controls">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      clearEchoGuard();
                      speechRec.cancel();
                      speechSynth.speak(activePromptText, lang, (outcome) => {
                        scheduleAutoMicAfterSpeech(outcome);
                      });
                    }}
                  >
                    <Volume2 size={15} aria-hidden="true" />
                    <span>{t.repeatBtn}</span>
                  </button>

                  {speechSynth.isSpeaking && (
                    <button
                      type="button"
                      className="btn btn-saffron btn-sm"
                      onClick={() => {
                        clearEchoGuard();
                        speechSynth.stop();
                      }}
                    >
                      <VolumeX size={15} aria-hidden="true" />
                      <span>{t.interruptSpeech}</span>
                    </button>
                  )}

                  {phaseMode === "core" ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={saving}
                      onClick={() => void handleMissingFallback("participant_skipped", attempts)}
                    >
                      <SkipForward size={15} aria-hidden="true" />
                      <span>{t.skipBtn}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-obsidian btn-sm"
                      disabled={saving}
                      onClick={() => void handleCompleteCollection()}
                    >
                      <span>{t.additionalFinishBtn}</span>
                      <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </section>

              {/* Confirmation Seal (handles BOTH button taps AND voice/typed Yes/Haan/Bilkul/Nahi corrections!) */}
              {awaitingConfirmation ? (
                <div className="z-readback-panel" role="region" aria-live="polite">
                  {transientTranscript && (
                    <div className="z-heard-pill">
                      <span>{t.voiceHeardPill}:</span>
                      <strong>“{transientTranscript}”</strong>
                    </div>
                  )}

                  <div>
                    <div className="z-composer-label">{t.candidateLabel}</div>
                    <div className="z-readback-value">
                      {phaseMode === "additional"
                        ? additionalCandidate
                        : extraction
                        ? lang === "hi"
                          ? extraction.display_hi
                          : extraction.display_en
                        : ""}
                    </div>
                  </div>

                  {phaseMode === "core" && (extraction?.normalization_note_en || extraction?.normalization_note_hi) && (
                    <p className="z-readback-note">
                      {lang === "hi" ? extraction.normalization_note_hi : extraction.normalization_note_en}
                    </p>
                  )}

                  {phaseMode === "core" && extraction?.requires_explicit_zero_confirm && (
                    <label className={`z-consent-check ${zeroConfirmChecked ? "checked" : ""}`}>
                      <input
                        type="checkbox"
                        checked={zeroConfirmChecked}
                        onChange={(e) => setZeroConfirmChecked(e.target.checked)}
                      />
                      <span>{t.zeroSalaryWarning}</span>
                    </label>
                  )}

                  <div className="z-readback-question">{t.readbackConfirmPrompt}</div>
                  <div className="z-confirm-row">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={saving || processing}
                      onClick={() =>
                        void (phaseMode === "additional"
                          ? handleConfirmAdditional()
                          : handleConfirmConcrete())
                      }
                    >
                      <Check size={18} aria-hidden="true" />
                      <span>{t.yesBtn}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={saving || processing}
                      onClick={() => void handleRejectReadback()}
                    >
                      <RotateCcw size={18} aria-hidden="true" />
                      <span>{t.noBtn}</span>
                    </button>
                  </div>

                  <form
                    className="z-confirm-reply-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runConfirmationInterpreter(confirmTypedInput);
                    }}
                  >
                    <input
                      type="text"
                      className="z-clarify-input"
                      placeholder={
                        lang === "hi"
                          ? "या लिखें: 'हाँ', 'सही है', या 'नहीं 12000'"
                          : "Or type reply: 'Yes', 'Haan', or 'No 12000'"
                      }
                      value={confirmTypedInput}
                      onChange={(e) => setConfirmTypedInput(e.target.value)}
                      disabled={isBusy}
                    />
                    <button
                      type="submit"
                      className="btn btn-obsidian btn-sm"
                      disabled={!confirmTypedInput.trim() || isBusy}
                    >
                      {t.typedSubmitBtn}
                    </button>
                  </form>
                </div>
              ) : showVagueCard ? (
                <div className="z-readback-panel" role="region" aria-live="polite">
                  {transientTranscript && (
                    <div className="z-heard-pill">
                      <span>{t.voiceHeardPill}:</span>
                      <strong>“{transientTranscript}”</strong>
                    </div>
                  )}
                  <div className="z-readback-value">
                    {lang === "hi" ? extraction?.display_hi : extraction?.display_en}
                  </div>
                  <div className="z-confirm-row">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={saving}
                      onClick={() => void handleSaveAsVague()}
                    >
                      {t.skipBtn}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={saving}
                      onClick={() => {
                        setExtraction(null);
                        setFeedbackMsg(null);
                      }}
                    >
                      {t.noBtn}
                    </button>
                  </div>
                </div>
              ) : (
                <form
                  className="z-composer-wrap"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (phaseMode === "additional") {
                      prepareAdditionalCandidate(typedInput);
                    } else {
                      void runCoreExtraction(typedInput);
                    }
                  }}
                >
                  <label htmlFor="typed-fallback-input" className="z-composer-label">
                    {t.typedFallbackTitle}
                  </label>
                  <div className={`z-composer-pill ${fallbackHighlighted ? "highlighted" : ""}`}>
                    <input
                      ref={typedInputRef}
                      id="typed-fallback-input"
                      type="text"
                      className="z-composer-input"
                      placeholder={
                        phaseMode === "additional"
                          ? t.additionalPlaceholder
                          : t.typedFallbackPlaceholder
                      }
                      value={typedInput}
                      onChange={(e) => setTypedInput(e.target.value)}
                      disabled={isBusy}
                    />
                    <button
                      type="submit"
                      className="btn btn-obsidian btn-pill-sm"
                      disabled={!typedInput.trim() || isBusy}
                    >
                      {phaseMode === "additional" ? t.additionalAddBtn : t.typedSubmitBtn}
                    </button>
                  </div>
                </form>
              )}

              {phaseMode === "additional" && myAdditionalTerms.length > 0 && (
                <div className="z-additional-saved-card" role="region" aria-label={t.additionalSavedListTitle}>
                  <div className="z-composer-label">{t.additionalSavedListTitle}</div>
                  <ul className="z-additional-list">
                    {myAdditionalTerms.map((item) => (
                      <li key={item.id} className="z-additional-item">
                        <span>{item.text}</span>
                        <button
                          type="button"
                          className="icon-btn-sm"
                          disabled={saving}
                          aria-label={t.stopDeleteBtn}
                          onClick={async () => {
                            setSaving(true);
                            try {
                              const next = await api.removeAdditionalTerm(state.code, token, item.id);
                              onStateChange(next);
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {speechErrorMessage && (
                <div className="z-voice-notice" role="alert">
                  <div>{speechErrorMessage}</div>
                  {speechRec.retryCount < 3 && (
                    <div className="z-notice-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => startVoiceCapture(true)}
                      >
                        <RefreshCw size={14} aria-hidden="true" />
                        <span>{t.retryVoiceBtn}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-obsidian btn-sm"
                        onClick={() => typedInputRef.current?.focus()}
                      >
                        <span>{t.typedFallbackTitle}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {!speechRec.supported && (
                <div className="z-voice-notice amber" role="status">
                  {t.speechUnsupportedNotice}
                </div>
              )}

              {hindiVoiceMissing && (
                <div className="z-voice-notice amber" role="status">
                  {t.ttsMissingVoiceNote}
                </div>
              )}

              {silencePrompted && (
                <div className="z-voice-notice amber" role="status">
                  <div>{questions.silence_prompt}</div>
                  <div className="z-notice-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => startVoiceCapture(false)}
                    >
                      {t.silenceContinue}
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={onPause}>
                      {t.pauseBtn}
                    </button>
                  </div>
                </div>
              )}

              {feedbackMsg && (
                <div className="z-voice-notice amber" role="status">
                  {feedbackMsg}
                </div>
              )}
            </div>

            {/* Structured Side Rail: Private Captured Folio (replaces empty space with genuine clarity) */}
            <aside className="z-voice-aside" aria-label={t.sevenTermsHeading}>
              <div className="z-aside-header">
                <span className="z-term-kicker" style={{ marginBottom: 0 }}>
                  {lang === "hi" ? "आपके निजी उत्तर" : "Your Private Entries"}
                </span>
                <span className="z-mono muted-sm">
                  {myCompletedSummaryCount}/{TERM_ORDER.length}
                </span>
              </div>
              <div className="z-aside-list">
                {TERM_ORDER.map((k, idx) => {
                  const ans = state.my_terms[k];
                  const qItem = questions.terms[idx];
                  const active = phaseMode === "core" && idx === termIndex;
                  const valText = ans
                    ? lang === "hi"
                      ? ans.display_hi
                      : ans.display_en
                    : lang === "hi"
                    ? "बाकी"
                    : "Pending";
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`z-aside-item ${active ? "active" : ""} ${ans ? "done" : ""}`}
                      onClick={() => {
                        if (isBusy) return;
                        resetTermTurnState();
                        setPhaseMode("core");
                        setTermIndex(idx);
                      }}
                    >
                      <span className="z-aside-num">0{idx + 1}</span>
                      <div className="z-aside-copy">
                        <div className="z-aside-title">{qItem?.title || k}</div>
                        <div className="z-aside-val">{valText}</div>
                      </div>
                    </button>
                  );
                })}
                <button
                  type="button"
                  className={`z-aside-item ${phaseMode === "additional" ? "active" : ""} ${
                    myAdditionalTerms.length > 0 ? "done" : ""
                  }`}
                  onClick={() => {
                    if (isBusy) return;
                    resetTermTurnState();
                    setPhaseMode("additional");
                  }}
                >
                  <span className="z-aside-num">+</span>
                  <div className="z-aside-copy">
                    <div className="z-aside-title">{t.additionalPhaseKicker}</div>
                    <div className="z-aside-val">
                      {myAdditionalTerms.length > 0
                        ? lang === "hi"
                          ? `${myAdditionalTerms.length} जोड़ी गई`
                          : `${myAdditionalTerms.length} added`
                        : lang === "hi"
                        ? "वैकल्पिक"
                        : "Optional"}
                    </div>
                  </div>
                </button>
              </div>
              <p className="muted-sm z-aside-note">
                {lang === "hi"
                  ? "ये केवल आपके निजी उत्तर हैं — दूसरा पक्ष इन्हें दोनों के पूरा होने के बाद ही देख सकेगा।"
                  : "Private to your browser until both finish."}
              </p>
            </aside>
          </div>

          <footer className="z-voice-footer">
            <p className="z-voice-privacy-whisper">
              {!state.other_joined ? `${t.shareCodeLabel}: #${state.code} · ` : ""}
              {capabilities?.speech_transcribe_available ? t.geminiSpeechPrivacyNote : t.speechPrivacyNote}
            </p>
            <button
              type="button"
              className="btn btn-obsidian"
              disabled={saving}
              onClick={() => void handleCompleteCollection()}
            >
              {t.finishCollection}
            </button>
          </footer>
        </div>
      </main>
    </div>
  );
}
