"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether the Listen action shows (the Android client's `TtsPlayer.config`):
 * the page asks `/api/tts` once and every chat reads the answer. The server
 * setting is one machine's, so the page's copy is one module state, not a
 * per-component fetch. A window's `storage` events carry nothing here (this
 * is not a browser preference), but as with `useFilesPlacement` the getter
 * renders "off" on the server and on the first client render, then reads the
 * stored answer.
 */

export interface SpeechAvailability {
  /** A speech server is configured; until the answer arrives the action stays away. */
  configured: boolean;
  /** Settings › General saved a new server: the next chat shows the new answer. */
  refresh: () => void;
}

interface State {
  configured: boolean;
  /** A load is on its way; a second mount shares it. */
  loading: boolean;
  /**
   * The load finished *and* the answer is trustworthy. A failed request leaves it
   * false: "no speech server" and "could not ask" must not read alike, or one
   * hiccup hides Listen until a page reload.
   */
  loaded: boolean;
  /** A request that never got an answer; the retry timer in `load()` re-asks. */
  failed: boolean;
}

/** How long a failed page-availability read waits before trying once more. */
const AVAILABILITY_RETRY_MS = 5_000;

let state: State = { configured: false, loading: false, loaded: false, failed: false };
const listeners = new Set<() => void>();
let pending: AbortController | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

const NOT_AVAILABLE: State = { configured: false, loading: false, loaded: false, failed: false };

function emit(): void {
  listeners.forEach((listener) => listener());
}

function clearRetry(): void {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
}

function load(): void {
  if (pending) return;
  clearRetry();
  const controller = new AbortController();
  pending = controller;
  state = { ...state, loading: true, loaded: false };
  emit();
  void fetch("/api/tts", { signal: controller.signal, cache: "no-store" })
    .then(async (response) => {
      // A non-OK answer is not "off": the route was unreachable or refused it.
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as { configured?: unknown };
      return data.configured === true;
    })
    .then(
      (configured) => {
        if (pending !== controller) return;
        pending = null;
        state = { configured, loading: false, loaded: true, failed: false };
        emit();
      },
      () => {
        if (pending !== controller) return;
        pending = null;
        // Stay unloaded so a remount asks again, and re-ask on a timer while the
        // page is still open — a server that came back must become visible.
        state = { ...state, loading: false, loaded: false, failed: true };
        emit();
        if (listeners.size > 0 && typeof window !== "undefined") {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (listeners.size > 0 && !state.loaded && !state.loading) load();
          }, AVAILABILITY_RETRY_MS);
        }
      },
    );
  controller.signal.addEventListener("abort", () => {
    if (pending === controller) pending = null;
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!state.loaded && !state.loading) load();
  return () => { listeners.delete(listener); };
}

function getSnapshot(): State {
  return state;
}

function getServerSnapshot(): State {
  return NOT_AVAILABLE;
}

export function refreshSpeechAvailability(): void {
  if (typeof window === "undefined") return;
  pending?.abort();
  pending = null;
  clearRetry();
  state = { ...state, loaded: false };
  emit();
  if (listeners.size > 0) load();
}

export function useSpeechAvailability(): SpeechAvailability {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return { configured: snapshot.configured, refresh: refreshSpeechAvailability };
}
