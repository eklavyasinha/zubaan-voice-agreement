import { useCallback, useEffect, useRef, useState } from "react";
import type { Language } from "../types";

export type SpeechErrorKind =
  | "network"
  | "notAllowed"
  | "audioCapture"
  | "serviceNotAllowed"
  | "generic";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function useSpeechRecognition(options: {
  suppressEcho: boolean;
  silenceTimeoutMs?: number;
  onSilence?: () => void;
}) {
  const { suppressEcho, silenceTimeoutMs = 8000, onSilence } = options;
  const ctor = getSpeechRecognitionCtor();
  const supported = Boolean(ctor);

  const [isConnecting, setIsConnecting] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [errorKind, setErrorKind] = useState<SpeechErrorKind | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const mountedRef = useRef(true);
  const suppressEchoRef = useRef(suppressEcho);
  suppressEchoRef.current = suppressEcho;
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const sessionSeqRef = useRef(0);
  const silenceTimerRef = useRef<number | null>(null);
  const heardAnySpeechRef = useRef(false);
  const onSilenceRef = useRef(onSilence);
  onSilenceRef.current = onSilence;

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    sessionSeqRef.current += 1;
    clearSilenceTimer();
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore already-stopped errors
      }
    }
    if (mountedRef.current) {
      setIsConnecting(false);
      setIsListening(false);
      setInterimTranscript("");
    }
  }, [clearSilenceTimer]);

  // Echo cancellation: immediately suspend active recognition whenever TTS begins speaking
  useEffect(() => {
    if (suppressEcho && (isListening || isConnecting)) {
      stop();
    }
  }, [suppressEcho, isConnecting, isListening, stop]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stop();
    };
  }, [stop]);

  const clearError = useCallback(() => {
    setErrorKind(null);
  }, []);

  const start = useCallback(
    (
      lang: Language,
      onFinalTranscript: (transcript: string) => void,
      opts?: { forceInterrupt?: boolean; isRetry?: boolean },
    ) => {
      if (!ctor) {
        setErrorKind("serviceNotAllowed");
        return;
      }
      if (suppressEchoRef.current && !opts?.forceInterrupt) {
        return;
      }

      // Guard against duplicate recognition starts
      stop();

      const seq = ++sessionSeqRef.current;
      const rec = new ctor();
      recognitionRef.current = rec;
      heardAnySpeechRef.current = false;

      rec.lang = lang === "hi" ? "hi-IN" : "en-IN";
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      setErrorKind(null);
      setInterimTranscript("");
      setIsConnecting(true);
      if (opts?.isRetry) {
        setRetryCount((c) => c + 1);
      }

      silenceTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        if (!heardAnySpeechRef.current) {
          stop();
          onSilenceRef.current?.();
        }
      }, silenceTimeoutMs);

      rec.onstart = () => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        setIsConnecting(false);
        setIsListening(true);
      };

      rec.onresult = (event: SpeechRecognitionEventLike) => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        heardAnySpeechRef.current = true;
        clearSilenceTimer();

        let interim = "";
        let finalText = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = result[0]?.transcript || "";
          if (result.isFinal) {
            finalText += text + " ";
          } else {
            interim += text;
          }
        }
        setInterimTranscript(interim.trim());

        const cleanFinal = finalText.trim();
        if (cleanFinal) {
          setRetryCount(0);
          stop();
          onFinalTranscript(cleanFinal);
        }
      };

      rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        clearSilenceTimer();
        if (event.error === "no-speech") {
          stop();
          onSilenceRef.current?.();
          return;
        }
        if (event.error !== "aborted") {
          if (event.error === "network") {
            setErrorKind("network");
          } else if (event.error === "not-allowed") {
            setErrorKind("notAllowed");
          } else if (event.error === "audio-capture") {
            setErrorKind("audioCapture");
          } else if (event.error === "service-not-allowed") {
            setErrorKind("serviceNotAllowed");
          } else {
            setErrorKind("generic");
          }
        }
        stop();
      };

      rec.onend = () => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        clearSilenceTimer();
        recognitionRef.current = null;
        setIsConnecting(false);
        setIsListening(false);
      };

      try {
        rec.start();
      } catch {
        stop();
        setErrorKind("generic");
      }
    },
    [clearSilenceTimer, ctor, silenceTimeoutMs, stop],
  );

  return {
    supported,
    isConnecting,
    isListening,
    interimTranscript,
    errorKind,
    retryCount,
    clearError,
    start,
    stop,
  };
}
