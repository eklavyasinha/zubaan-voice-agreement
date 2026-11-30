import { useCallback, useEffect, useRef, useState } from "react";
import type { Language } from "../types";

export interface SpeechPlaybackOutcome {
  started: boolean;
  blocked: boolean;
}

export function useSpeechSynthesis() {
  const supported =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined";
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const mountedRef = useRef(true);
  const speakSeqRef = useRef(0);
  const scheduleTimerRef = useRef<number | null>(null);
  const startWatchdogRef = useRef<number | null>(null);
  const endWatchdogRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (scheduleTimerRef.current !== null) {
      window.clearTimeout(scheduleTimerRef.current);
      scheduleTimerRef.current = null;
    }
    if (startWatchdogRef.current !== null) {
      window.clearTimeout(startWatchdogRef.current);
      startWatchdogRef.current = null;
    }
    if (endWatchdogRef.current !== null) {
      window.clearTimeout(endWatchdogRef.current);
      endWatchdogRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (!supported) return;

    const loadVoices = () => {
      if (!mountedRef.current) return;
      setVoices(window.speechSynthesis.getVoices());
    };
    loadVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);

    return () => {
      mountedRef.current = false;
      clearTimers();
      window.speechSynthesis.removeEventListener?.("voiceschanged", loadVoices);
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore teardown cancel errors
      }
    };
  }, [clearTimers, supported]);

  const hasVoiceForLanguage = useCallback(
    (lang: Language): boolean => {
      if (!supported) return false;
      if (voices.length === 0) return true;
      const prefix = lang === "hi" ? "hi" : "en";
      return voices.some((v) => v.lang.toLowerCase().startsWith(prefix));
    },
    [supported, voices],
  );

  const stop = useCallback(() => {
    speakSeqRef.current += 1;
    clearTimers();
    if (supported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (mountedRef.current) {
      setIsSpeaking(false);
    }
  }, [clearTimers, supported]);

  const speak = useCallback(
    (text: string, lang: Language, onComplete?: (outcome: SpeechPlaybackOutcome) => void) => {
      const clean = text.trim();
      if (!supported || !clean) {
        onComplete?.({ started: false, blocked: false });
        return;
      }

      const seq = ++speakSeqRef.current;
      clearTimers();

      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }

      const startSpeaking = () => {
        if (!mountedRef.current || speakSeqRef.current !== seq) return;

        const loadedVoices = window.speechSynthesis.getVoices();
        const prefix = lang === "hi" ? "hi" : "en";
        const matchingVoice =
          loadedVoices.find((v) => v.lang.toLowerCase() === (lang === "hi" ? "hi-in" : "en-in")) ||
          loadedVoices.find((v) => v.lang.toLowerCase().startsWith(prefix));

        if (lang === "hi" && loadedVoices.length > 0 && !matchingVoice) {
          setIsSpeaking(false);
          onComplete?.({ started: false, blocked: false });
          return;
        }

        const utterance = new SpeechSynthesisUtterance(clean);
        utterance.lang = lang === "hi" ? "hi-IN" : "en-IN";
        if (matchingVoice) {
          utterance.voice = matchingVoice;
        }
        utterance.rate = 0.96;

        let started = false;
        let finished = false;
        const finish = (outcome: SpeechPlaybackOutcome) => {
          if (finished) return;
          finished = true;
          clearTimers();
          if (mountedRef.current && speakSeqRef.current === seq) {
            setIsSpeaking(false);
            if (!outcome.blocked) {
              setAutoplayBlocked(false);
            }
            onComplete?.(outcome);
          }
        };

        utterance.onstart = () => {
          if (!mountedRef.current || speakSeqRef.current !== seq) return;
          started = true;
          if (startWatchdogRef.current !== null) {
            window.clearTimeout(startWatchdogRef.current);
            startWatchdogRef.current = null;
          }
          setAutoplayBlocked(false);
          setIsSpeaking(true);

          // Safety ceiling in case Chrome drops onend after long utterance
          const words = clean.split(/\s+/).length;
          const maxMs = Math.max(5500, Math.min(18000, words * 780));
          endWatchdogRef.current = window.setTimeout(() => {
            if (!finished && mountedRef.current && speakSeqRef.current === seq) {
              try {
                window.speechSynthesis.cancel();
              } catch {
                // Ignore
              }
              finish({ started: true, blocked: false });
            }
          }, maxMs);
        };

        utterance.onend = () => {
          finish({ started: true, blocked: false });
        };

        utterance.onerror = (ev) => {
          const errName = (ev as unknown as { error?: string })?.error || "";
          const blocked = !started && (errName === "not-allowed" || errName === "synthesis-unavailable");
          if (blocked && mountedRef.current) {
            setAutoplayBlocked(true);
          }
          finish({ started, blocked });
        };

        if (mountedRef.current) {
          setIsSpeaking(true);
        }

        try {
          window.speechSynthesis.speak(utterance);
        } catch {
          if (mountedRef.current) setAutoplayBlocked(true);
          finish({ started: false, blocked: true });
          return;
        }

        // Watchdog for browsers where autoplay silently blocks speak() without firing onerror/onstart
        startWatchdogRef.current = window.setTimeout(() => {
          if (finished || started || !mountedRef.current || speakSeqRef.current !== seq) return;
          const activeNow = Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending);
          if (!activeNow) {
            setAutoplayBlocked(true);
            finish({ started: false, blocked: true });
          } else {
            // Secondary grace period if OS voice initialization is taking ~1s
            endWatchdogRef.current = window.setTimeout(() => {
              if (!started && !finished && mountedRef.current && speakSeqRef.current === seq) {
                try {
                  window.speechSynthesis.cancel();
                } catch {
                  // Ignore
                }
                setAutoplayBlocked(true);
                finish({ started: false, blocked: true });
              }
            }, 1400);
          }
        }, 950);
      };

      // Small defer prevents Chromium cancel() + immediate speak() silent-drop bug
      scheduleTimerRef.current = window.setTimeout(startSpeaking, 48);
    },
    [clearTimers, supported],
  );

  return {
    supported,
    isSpeaking,
    autoplayBlocked,
    hasVoiceForLanguage,
    speak,
    stop,
  };
}
