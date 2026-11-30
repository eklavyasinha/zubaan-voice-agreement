import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import type { AgreementState } from "../types";

export function useAgreementPoll(
  code: string | null,
  token: string | null,
  enabled: boolean,
  intervalMs = 5000,
) {
  const [state, setState] = useState<AgreementState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expiredOrDeleted, setExpiredOrDeleted] = useState(false);
  const mountedRef = useRef(true);
  const activeKeyRef = useRef<string | null>(null);
  const seqRef = useRef(0);

  const currentKey = enabled && code && token ? `${code}:${token}` : null;
  activeKeyRef.current = currentKey;

  const refresh = useCallback(async () => {
    if (!code || !token || !enabled) return;
    const reqKey = `${code}:${token}`;
    const seq = ++seqRef.current;
    try {
      const next = await api.getState(code, token);
      if (!mountedRef.current || activeKeyRef.current !== reqKey || seq !== seqRef.current) return;
      setState(next);
      setError(null);
      setExpiredOrDeleted(false);
    } catch (err) {
      if (!mountedRef.current || activeKeyRef.current !== reqKey || seq !== seqRef.current) return;
      if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
        setExpiredOrDeleted(true);
      }
      setError(err instanceof Error ? err.message : "Failed to refresh agreement state.");
    }
  }, [code, enabled, token]);

  useEffect(() => {
    mountedRef.current = true;
    // Always reset stale expiry/error state when switching sessions or clearing session
    setExpiredOrDeleted(false);
    setError(null);
    if (!enabled || !code || !token) {
      seqRef.current += 1;
      return () => {
        mountedRef.current = false;
      };
    }

    void refresh();
    const id = window.setInterval(() => {
      void refresh();
    }, intervalMs);

    return () => {
      mountedRef.current = false;
      window.clearInterval(id);
    };
  }, [code, enabled, intervalMs, refresh, token]);

  const resetPollFlags = useCallback(() => {
    seqRef.current += 1;
    setExpiredOrDeleted(false);
    setError(null);
  }, []);

  return { state, setState, error, expiredOrDeleted, refresh, resetPollFlags };
}
