"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SpeechPlayer, type ListenAction, type SpeechAudio, type SpeechFailure, type SpeechState } from "@/lib/tts-player";
import { parseSpeechFailure, speechSpeed } from "@/lib/tts-settings";

/** The last speed a page picked, so the next message starts as fast as the last one ended. */
const SPEECH_SPEED_STORAGE_KEY = "pi-speech-speed";

function readStoredSpeed(): number {
  try {
    return speechSpeed(window.localStorage.getItem(SPEECH_SPEED_STORAGE_KEY));
  } catch {
    return 1;
  }
}

/**
 * The route's refusal as a code the page translates (`app/api/tts/route.ts`'s
 * `failure`), or null when it gave nothing this build understands. The body is
 * read whole so the response is never left half-read; the English `error` beside
 * it is for logs, not the notice.
 */
async function refusalFailure(response: Response): Promise<SpeechAudio> {
  const raw = await response.text().catch(() => "");
  try {
    return { failure: parseSpeechFailure((JSON.parse(raw) as { failure?: unknown } | null)?.failure) };
  } catch {
    return null;
  }
}

function storeSpeed(speed: number): void {
  try {
    window.localStorage.setItem(SPEECH_SPEED_STORAGE_KEY, String(speed));
  } catch {
    // Best-effort browser preference.
  }
}

export interface SpeechController {
  /** The bar's state; idle hides the bar. */
  state: SpeechState;
  /** What a message's footer shows and calls: one object, so memoized messages skip unchanged ones. */
  action: ListenAction;
  /** The player itself: the bar reads `currentProgress` from it, off the page's render. */
  player: SpeechPlayer;
  /** Reads a message aloud, or pauses/resumes it when it is the one playing. Must run from its click. */
  listen: (key: string, markdown: string) => void;
  toggle: () => void;
  setSpeed: (speed: number) => void;
  stop: () => void;
}

/**
 * The page's one Listen player (`AppShell`, like the completion chime): a
 * message plays at a time however many chats show it, and it stops when the
 * page goes away. `onError` reaches a server it could not read through.
 */
export function useSpeechPlayer(onError: (failure: SpeechFailure) => void): SpeechController {
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const [state, setState] = useState<SpeechState>({ status: "idle" });

  const playerRef = useRef<SpeechPlayer | null>(null);
  if (playerRef.current === null) {
    playerRef.current = new SpeechPlayer({
      fetchAudio: async (text, signal) => {
        let response: Response;
        try {
          response = await fetch("/api/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
            signal,
          });
        } catch {
          // The page could not reach even its own server: there is no reason to read.
          return null;
        }
        // The route's answer says what the speech server did, so the page can say it too.
        if (!response.ok) return refusalFailure(response);
        const blob = await response.blob().catch(() => null);
        return blob && blob.size > 0 ? blob : null;
      },
      onError: (failure) => onErrorRef.current(failure),
      onChange: setState,
    });
  }
  const player = playerRef.current;

  useEffect(() => {
    player.setSpeed(readStoredSpeed());
    // The page went away: nothing must keep playing.
    return () => player.stop();
  }, [player]);

  const listen = useCallback((key: string, markdown: string) => {
    // The click that starts a message is the gesture the element needs.
    if (player.current.status === "idle") player.unlock();
    player.play(key, markdown);
  }, [player]);

  const setSpeed = useCallback((speed: number) => {
    player.setSpeed(speed);
    storeSpeed(speed);
  }, [player]);

  const action = useMemo<ListenAction>(() => ({
    activeKey: state.status === "idle" ? null : state.key,
    loadingKey: state.status === "loading" ? state.key : null,
    paused: state.status === "playing" && state.paused,
    onListen: listen,
  }), [listen, state]);

  return useMemo(
    () => ({ state, player, action, listen, toggle: () => player.toggle(), setSpeed, stop: () => player.stop() }),
    [action, listen, player, setSpeed, state],
  );
}
