"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { SelectorRow } from "./SelectorRow";
import { SPEECH_SPEED_CHOICES, formatSpeechSpeed } from "@/lib/tts-settings";
import type { SpeechController } from "@/hooks/useSpeechPlayer";

function PlayIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5.5v13a1 1 0 0 0 1.53.85l10-6.5a1 1 0 0 0 0-1.7l-10-6.5A1 1 0 0 0 8 5.5Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="4.5" width="4" height="15" rx="1.2" />
      <rect x="14" y="4.5" width="4" height="15" rx="1.2" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

/**
 * The Listen bar (the Android client's floating Telegram-style bar): under the
 * chat's toolbar while a message is being read, with play or pause, the
 * message's first words, the speed, and a close that stops the reading. The
 * speed needs no re-synthesis; it applies at once and to the next message.
 */
export function SpeechBar({ speech }: { speech: SpeechController }) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const { state } = speech;
  // The progress line is drawn on the bar's own frame, straight from the
  // player's value: no React state changes, so playback re-renders nothing —
  // not the page, not the chat column the bar sits in.
  const fillRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (state.status === "idle") return;
    let frame = 0;
    const step = () => {
      const fill = fillRef.current;
      if (fill) fill.style.width = `${Math.round(speech.player.currentProgress * 100)}%`;
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [speech.player, state.status]);
  const [speedOpen, setSpeedOpen] = useState(false);
  const speedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!speedOpen) return;
    const close = (event: PointerEvent) => {
      if (!speedRef.current?.contains(event.target as Node)) setSpeedOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      // Nearer surfaces take Escape first: closing this menu must not also stop
      // the running agent (hooks/useKeyboardShortcuts.ts skips handled events).
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setSpeedOpen(false);
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [speedOpen]);

  // The bar leaves as it stops: no row to draw between messages.
  if (state.status === "idle") return null;
  const loading = state.status === "loading";
  const paused = state.status === "playing" && state.paused;
  const speed = state.speed;
  const title = state.title;
  const buttonLabel = loading
    ? t("chat.listenSynthesizing")
    : paused ? t("chat.listenPlay") : t("chat.listenPause");

  return (
    <div
      role="region"
      aria-label={t("chat.listenTitle")}
      style={{
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: 10,
        height: 38,
        padding: "0 8px 0 10px",
        background: "var(--bg-panel)",
        borderBottom: "1px solid var(--border)",
      }}
    >
      <button
        type="button"
        onClick={speech.toggle}
        disabled={loading}
        aria-label={buttonLabel}
        title={buttonLabel}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          width: 26, height: 26, padding: 0, flexShrink: 0,
          borderRadius: "50%",
          border: "none",
          background: "var(--bg-hover)",
          color: loading ? "var(--text-dim)" : "var(--text)",
          cursor: loading ? "default" : "pointer",
        }}
      >
        {loading
          ? <svg className="animate-spin motion-reduce:animate-none" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" /><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg>
          : paused ? <PlayIcon /> : <PauseIcon />}
      </button>

      <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
        <span
          style={{
            display: "block",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: 12,
            color: loading ? "var(--text-dim)" : "var(--text)",
          }}
        >
          {/* The words stay in view while the first chunk is on its way: the button says the wait. */}
          {title || t("chat.listenSynthesizing")}
        </span>
        {state.status === "playing" && (
          <span
            aria-hidden="true"
            style={{
              position: "absolute", left: 0, right: 0, bottom: -5, height: 2, borderRadius: 1,
              background: "var(--border)",
            }}
          >
            <span
              ref={fillRef}
              style={{ display: "block", height: "100%", borderRadius: 1, width: 0, background: "var(--accent)" }}
            />
          </span>
        )}
      </div>

      <div ref={speedRef} style={{ position: "relative", flexShrink: 0 }}>
        <button
          type="button"
          onClick={() => setSpeedOpen((open) => !open)}
          disabled={loading}
          aria-haspopup="listbox"
          aria-expanded={speedOpen}
          aria-label={t("chat.listenSpeed")}
          title={t("chat.listenSpeed")}
          style={{
            display: "flex", alignItems: "center", gap: 4,
            height: 26, padding: "0 8px",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: speedOpen ? "var(--bg-hover)" : "transparent",
            color: loading ? "var(--text-dim)" : "var(--accent)",
            fontSize: 11,
            fontVariantNumeric: "tabular-nums",
            cursor: loading ? "default" : "pointer",
          }}
        >
          {formatSpeechSpeed(speed)}
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
        {speedOpen && (
          <div
            role="listbox"
            aria-label={t("chat.listenSpeed")}
            style={{
              position: "absolute",
              // The bar sits at the chat's top, so its menu opens downward, inside the column.
              top: "calc(100% + 6px)",
              right: 0,
              zIndex: 60,
              minWidth: 140,
              padding: 4,
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 10,
              boxShadow: "var(--shadow-md)",
            }}
          >
            {SPEECH_SPEED_CHOICES.map((choice) => (
              <SelectorRow
                key={choice}
                active={choice === speed}
                onSelect={() => {
                  setSpeedOpen(false);
                  speech.setSpeed(choice);
                }}
              >
                <span style={{ flex: 1 }}>{formatSpeechSpeed(choice)}</span>
                {choice === 1 && <span style={{ fontSize: 10, color: "var(--text-dim)" }}>{t("chat.listenSpeedNormal")}</span>}
              </SelectorRow>
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={speech.stop}
        aria-label={t("chat.listenStop")}
        title={t("chat.listenStop")}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          width: isMobile ? 32 : 26, height: 26, padding: 0, flexShrink: 0,
          border: "none", borderRadius: "50%",
          background: "none",
          color: "var(--text-muted)",
          cursor: "pointer",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.background = "none"; }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
