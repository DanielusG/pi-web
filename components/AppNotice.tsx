"use client";

import { useEffect } from "react";

/**
 * The page's one-line error, for a failure that belongs to the app rather than
 * a chat (a speech server the Listen bar could not reach, while its chat is a
 * subagent's panel with no composer to put a notice in). It sits at the
 * bottom's centre, above everything, and dismisses itself.
 */
export function AppNotice({ message, onDismiss }: { message: string | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(onDismiss, 6000);
    return () => clearTimeout(timer);
  }, [message, onDismiss]);

  if (!message) return null;
  return (
    <div
      role="alert"
      style={{
        position: "fixed",
        left: "50%",
        bottom: "calc(env(safe-area-inset-bottom) + 18px)",
        transform: "translateX(-50%)",
        zIndex: 500,
        maxWidth: "min(92vw, 560px)",
        padding: "9px 14px",
        borderRadius: 10,
        border: "1px solid color-mix(in srgb, var(--danger) 34%, var(--border))",
        background: "var(--bg)",
        color: "var(--text)",
        boxShadow: "var(--shadow-md)",
        fontSize: 12,
        lineHeight: 1.5,
        overflowWrap: "anywhere",
      }}
    >
      {message}
    </div>
  );
}
