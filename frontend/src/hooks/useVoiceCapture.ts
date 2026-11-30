import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Language } from "../types";

export type VoiceErrorKind =
  | "network"
  | "notAllowed"
  | "audioCapture"
  | "serviceNotAllowed"
  | "emptySpeech"
  | "timeout"
  | "quota"
  | "generic";

export type VoiceEngine = "gemini_mic" | "browser_speech" | "none";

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

function canUseMediaRecorder(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined"
  );
}

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "";
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return "";
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      const comma = raw.indexOf(",");
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error("Could not read recorded audio."));
    reader.readAsDataURL(blob);
  });
}

const ZERO_BARS = [0, 0, 0, 0, 0, 0, 0];

export function useVoiceCapture(options: {
  preferGeminiAudio: boolean;
  suppressEcho: boolean;
  silenceTimeoutMs?: number;
  onSilence?: () => void;
}) {
  const { preferGeminiAudio, suppressEcho, silenceTimeoutMs = 9500, onSilence } = options;
  const hasMediaMic = canUseMediaRecorder();
  const ctor = getSpeechRecognitionCtor();
  const hasBrowserSpeech = Boolean(ctor);

  const activeEngine: VoiceEngine =
    preferGeminiAudio && hasMediaMic
      ? "gemini_mic"
      : hasBrowserSpeech
      ? "browser_speech"
      : "none";
  const supported = activeEngine !== "none";

  const [isConnecting, setIsConnecting] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [waveformBars, setWaveformBars] = useState<number[]>(ZERO_BARS);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [errorKind, setErrorKind] = useState<VoiceErrorKind | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [micPermissionGranted, setMicPermissionGranted] = useState(false);

  const mountedRef = useRef(true);
  const suppressEchoRef = useRef(suppressEcho);
  suppressEchoRef.current = suppressEcho;
  const onSilenceRef = useRef(onSilence);
  onSilenceRef.current = onSilence;

  const sessionSeqRef = useRef(0);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const silenceTimerRef = useRef<number | null>(null);
  const maxClipTimerRef = useRef<number | null>(null);
  const discardOnStopRef = useRef(false);
  const chunksRef = useRef<Blob[]>([]);
  const onFinalRef = useRef<((transcript: string) => void) | null>(null);

  // Check browser Permissions API passively (never prompts before user action)
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.permissions?.query) return;
    let active = true;
    void navigator.permissions
      .query({ name: "microphone" as PermissionName })
      .then((status) => {
        if (!active || !mountedRef.current) return;
        setMicPermissionGranted(status.state === "granted");
        status.onchange = () => {
          if (mountedRef.current) {
            setMicPermissionGranted(status.state === "granted");
          }
        };
      })
      .catch(() => null);
    return () => {
      active = false;
    };
  }, []);

  const clearTimersAndMeters = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (maxClipTimerRef.current !== null) {
      window.clearTimeout(maxClipTimerRef.current);
      maxClipTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => null);
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (mountedRef.current) {
      setAudioLevel(0);
      setWaveformBars(ZERO_BARS);
    }
  }, []);

  const cancel = useCallback(() => {
    sessionSeqRef.current += 1;
    discardOnStopRef.current = true;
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
        // Ignore already-stopped recognition
      }
    }
    const mr = recorderRef.current;
    recorderRef.current = null;
    if (mr && mr.state !== "inactive") {
      try {
        mr.stop();
      } catch {
        // Ignore already-stopped recorder
      }
    }
    clearTimersAndMeters();
    if (mountedRef.current) {
      setIsConnecting(false);
      setIsListening(false);
      setIsTranscribing(false);
      setInterimTranscript("");
    }
  }, [clearTimersAndMeters]);

  const stop = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state === "recording") {
      discardOnStopRef.current = false;
      clearTimersAndMeters();
      try {
        recorderRef.current.stop();
      } catch {
        cancel();
      }
      if (mountedRef.current) {
        setIsListening(false);
      }
      return;
    }
    cancel();
  }, [cancel, clearTimersAndMeters]);

  useEffect(() => {
    if (suppressEcho && (isListening || isConnecting)) {
      cancel();
    }
  }, [cancel, isConnecting, isListening, suppressEcho]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancel();
    };
  }, [cancel]);

  const clearError = useCallback(() => {
    setErrorKind(null);
  }, []);

  const startGeminiMic = useCallback(
    async (lang: Language, seq: number) => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!mountedRef.current || sessionSeqRef.current !== seq) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        setMicPermissionGranted(true);
        streamRef.current = stream;

        const chosenMime = pickSupportedAudioMime();
        const recorder = chosenMime
          ? new MediaRecorder(stream, { mimeType: chosenMime })
          : new MediaRecorder(stream);
        recorderRef.current = recorder;
        chunksRef.current = [];
        discardOnStopRef.current = false;

        let heardVoiceOnset = false;
        let lastSoundAt = performance.now();

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          try {
            const ctx = new AudioCtx();
            audioCtxRef.current = ctx;
            const src = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            src.connect(analyser);
            const timeBuf = new Uint8Array(analyser.fftSize);
            const freqBuf = new Uint8Array(analyser.frequencyBinCount);

            const tick = () => {
              if (!mountedRef.current || sessionSeqRef.current !== seq || recorder.state !== "recording") {
                return;
              }
              analyser.getByteTimeDomainData(timeBuf);
              analyser.getByteFrequencyData(freqBuf);

              let sumSq = 0;
              for (let i = 0; i < timeBuf.length; i += 1) {
                const v = (timeBuf[i] - 128) / 128;
                sumSq += v * v;
              }
              const rms = Math.sqrt(sumSq / timeBuf.length);
              const normalized = Math.min(1, rms * 6.5);
              setAudioLevel(normalized);

              // Derive 7 real spectral envelope bars directly from FFT bins
              const bars: number[] = [];
              const binsPerBand = Math.max(1, Math.floor(freqBuf.length / 10));
              for (let b = 0; b < 7; b += 1) {
                let acc = 0;
                const startIdx = 1 + b * binsPerBand;
                for (let k = 0; k < binsPerBand; k += 1) {
                  acc += freqBuf[Math.min(freqBuf.length - 1, startIdx + k)];
                }
                bars.push(Math.min(1, acc / (binsPerBand * 165)));
              }
              setWaveformBars(bars);

              const now = performance.now();
              if (rms > 0.014) {
                heardVoiceOnset = true;
                lastSoundAt = now;
              } else if (heardVoiceOnset && now - lastSoundAt > 1700) {
                stop();
                return;
              }
              rafRef.current = window.requestAnimationFrame(tick);
            };
            rafRef.current = window.requestAnimationFrame(tick);
          } catch {
            // Metering optional; manual Stop button remains active
          }
        }

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            chunksRef.current.push(ev.data);
          }
        };

        recorder.onstart = () => {
          if (!mountedRef.current || sessionSeqRef.current !== seq) return;
          setIsConnecting(false);
          setIsListening(true);
        };

        recorder.onstop = async () => {
          const shouldDiscard = discardOnStopRef.current;
          const recordedChunks = chunksRef.current;
          const mime = recorder.mimeType || chosenMime || "audio/webm";
          recorderRef.current = null;
          clearTimersAndMeters();

          if (!mountedRef.current || shouldDiscard || sessionSeqRef.current !== seq) {
            return;
          }

          const blob = new Blob(recordedChunks, { type: mime });
          if (blob.size < 120) {
            setErrorKind("emptySpeech");
            return;
          }

          setIsTranscribing(true);
          try {
            const b64 = await blobToBase64(blob);
            if (!mountedRef.current || sessionSeqRef.current !== seq) return;
            const res = await api.transcribeAudio(b64, mime, lang);
            if (!mountedRef.current || sessionSeqRef.current !== seq) return;

            if (res.error_kind) {
              if (res.error_kind === "empty_speech") {
                setErrorKind("emptySpeech");
              } else if (res.error_kind === "timeout") {
                setErrorKind("timeout");
              } else if (res.error_kind === "quota") {
                setErrorKind("quota");
              } else if (res.error_kind === "unavailable" || res.error_kind === "network") {
                setErrorKind("network");
              } else {
                setErrorKind("generic");
              }
              return;
            }

            if (res.transcript.trim()) {
              setRetryCount(0);
              onFinalRef.current?.(res.transcript.trim());
            } else {
              setErrorKind("emptySpeech");
            }
          } catch {
            if (mountedRef.current && sessionSeqRef.current === seq) {
              setErrorKind("network");
            }
          } finally {
            if (mountedRef.current) {
              setIsTranscribing(false);
            }
          }
        };

        recorder.onerror = () => {
          if (!mountedRef.current || sessionSeqRef.current !== seq) return;
          cancel();
          setErrorKind("audioCapture");
        };

        silenceTimerRef.current = window.setTimeout(() => {
          if (!mountedRef.current || sessionSeqRef.current !== seq) return;
          if (!heardVoiceOnset && recorder.state === "recording") {
            cancel();
            onSilenceRef.current?.();
          }
        }, silenceTimeoutMs);

        maxClipTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current && sessionSeqRef.current === seq && recorder.state === "recording") {
            stop();
          }
        }, 16000);

        recorder.start(250);
      } catch (err) {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        clearTimersAndMeters();
        setIsConnecting(false);
        setIsListening(false);
        const name = err instanceof Error ? err.name : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
          setMicPermissionGranted(false);
          setErrorKind(window.isSecureContext === false ? "serviceNotAllowed" : "notAllowed");
        } else if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "NotReadableError") {
          setErrorKind("audioCapture");
        } else {
          setErrorKind("generic");
        }
      }
    },
    [cancel, clearTimersAndMeters, silenceTimeoutMs, stop],
  );

  const startBrowserSpeech = useCallback(
    (lang: Language, seq: number) => {
      if (!ctor) {
        setErrorKind("serviceNotAllowed");
        return;
      }
      const rec = new ctor();
      recognitionRef.current = rec;
      let heardAnySpeech = false;

      rec.lang = lang === "hi" ? "hi-IN" : "en-IN";
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      silenceTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        if (!heardAnySpeech) {
          cancel();
          onSilenceRef.current?.();
        }
      }, silenceTimeoutMs);

      rec.onstart = () => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        setMicPermissionGranted(true);
        setIsConnecting(false);
        setIsListening(true);
      };

      rec.onresult = (event: SpeechRecognitionEventLike) => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        heardAnySpeech = true;
        if (silenceTimerRef.current !== null) {
          window.clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = null;
        }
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
          cancel();
          onFinalRef.current?.(cleanFinal);
        }
      };

      rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        if (event.error === "no-speech") {
          cancel();
          onSilenceRef.current?.();
          return;
        }
        if (event.error !== "aborted") {
          if (event.error === "network") {
            setErrorKind("network");
          } else if (event.error === "not-allowed") {
            setMicPermissionGranted(false);
            setErrorKind("notAllowed");
          } else if (event.error === "audio-capture") {
            setErrorKind("audioCapture");
          } else if (event.error === "service-not-allowed") {
            setErrorKind("serviceNotAllowed");
          } else {
            setErrorKind("generic");
          }
        }
        cancel();
      };

      rec.onend = () => {
        if (!mountedRef.current || sessionSeqRef.current !== seq) return;
        clearTimersAndMeters();
        recognitionRef.current = null;
        setIsConnecting(false);
        setIsListening(false);
      };

      try {
        rec.start();
      } catch {
        cancel();
        setErrorKind("generic");
      }
    },
    [cancel, clearTimersAndMeters, ctor, silenceTimeoutMs],
  );

  const start = useCallback(
    (
      lang: Language,
      onFinalTranscript: (transcript: string) => void,
      opts?: { forceInterrupt?: boolean; isRetry?: boolean },
    ) => {
      if (!supported) {
        setErrorKind("serviceNotAllowed");
        return;
      }
      if (suppressEchoRef.current && !opts?.forceInterrupt) {
        return;
      }

      cancel();
      const seq = ++sessionSeqRef.current;
      onFinalRef.current = onFinalTranscript;
      setErrorKind(null);
      setInterimTranscript("");
      setIsConnecting(true);
      if (opts?.isRetry) {
        setRetryCount((c) => c + 1);
      }

      if (activeEngine === "gemini_mic") {
        void startGeminiMic(lang, seq);
      } else {
        startBrowserSpeech(lang, seq);
      }
    },
    [activeEngine, cancel, startBrowserSpeech, startGeminiMic, supported],
  );

  return {
    supported,
    activeEngine,
    micPermissionGranted,
    isConnecting,
    isListening,
    isTranscribing,
    audioLevel,
    waveformBars,
    interimTranscript,
    errorKind,
    retryCount,
    clearError,
    start,
    stop,
    cancel,
  };
}
