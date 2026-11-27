import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { readSpeechSettings } from "@/lib/tts-settings-file";
import { speechEndpoint, speechRequestBody } from "@/lib/tts-settings";
import type { SpeechFailure } from "@/lib/tts-player";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The Listen action's speech (lib/tts-settings.ts): GET says whether a speech
// server is configured, POST reads one chunk of a message aloud.
//
// The request goes out from here, not from the browser: the speech server is
// the machine running pi-web's neighbour, and the address is the operator's
// setting, so the page never learns it, and a phone on the same Wi-Fi needs no
// second route to it. The reply streams through unchanged, so the first audio
// arrives while the server still synthesizes.

/** A chunk is a few sentences; anything far bigger is not a message a bar asked for. */
const MAX_INPUT_CHARS = 8_000;
/** A whole request's ceiling; the client aborts when its bar closes sooner. */
const UPSTREAM_TIMEOUT_MS = 120_000;

function errorResponse(error: unknown, status = 500) {
  return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
}

/**
 * A refusal the page's bar shows as its notice: `error` stays for the plain
 * shape (`lib/missing-cwd.ts`'s precedent — a message and a code side by side),
 * `failure` is what the page keys its localized line on.
 */
function failureResponse(failure: SpeechFailure, status: number) {
  const error = "The speech server could not read this message";
  return NextResponse.json({ error, failure }, { status });
}

export async function GET() {
  const settings = readSpeechSettings();
  return NextResponse.json({ configured: Boolean(settings.url) });
}

export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) return errorResponse("Untrusted API request", 403);
  if (!hasJsonContentType(req)) return errorResponse("Content-Type must be application/json", 415);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body", 400);
  }
  const text = (body as { text?: unknown } | null)?.text;
  if (typeof text !== "string" || text.trim().length === 0) return errorResponse("text must be a non-empty string", 400);
  if (text.length > MAX_INPUT_CHARS) return errorResponse(`text must be at most ${MAX_INPUT_CHARS} characters`, 413);

  // The server's own setting, never a value the page sends: the request goes out
  // from this machine, so only the operator may say where to.
  const settings = readSpeechSettings();
  if (!settings.url) return errorResponse("Text to speech is not configured", 409);

  // The client aborting (its bar closed, another message chosen) ends the upstream request too.
  // It can already have gone by the time the handler runs: `abort` does not replay, so
  // without this check a request abandoned right after its body was sent would hold the
  // upstream open to the timeout below.
  if (req.signal.aborted) return errorResponse("The speech request was cancelled", 499);
  // Named `upstreamAbort`: `pull`'s own parameter is also called `controller`.
  const upstreamAbort = new AbortController();
  const onAbort = () => upstreamAbort.abort();
  req.signal.addEventListener("abort", onAbort);
  const timeout = setTimeout(() => upstreamAbort.abort(), UPSTREAM_TIMEOUT_MS);
  const release = () => {
    clearTimeout(timeout);
    req.signal.removeEventListener("abort", onAbort);
  };

  let upstream: Response;
  try {
    upstream = await fetch(speechEndpoint(settings.url), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "audio/*" },
      body: JSON.stringify(speechRequestBody(settings, text)),
      signal: upstreamAbort.signal,
      cache: "no-store",
      // Only the configured address is contacted: a 3xx would re-issue this POST
      // elsewhere from pi-web's network position (lib/provider-usage.ts's rule).
      redirect: "error",
    });
  } catch {
    release();
    return failureResponse({ code: "unreachable" }, 502);
  }

  if (!upstream.ok || !upstream.body) {
    release();
    void upstream.body?.cancel().catch(() => {});
    // The upstream message is not passed on: it can carry the address or the text.
    return failureResponse({ code: "upstream", status: upstream.status }, 502);
  }

  // What a streamed WAV answers with; the type the server names is passed on as it stands.
  const contentType = upstream.headers.get("content-type") ?? "audio/wav";
  const reader = upstream.body.getReader();
  // A client that goes away (its bar closed) takes the upstream request with it.
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await reader.read();
      } catch (error) {
        release();
        controller.error(error);
        return;
      }
      if (result.done) {
        release();
        controller.close();
        return;
      }
      controller.enqueue(result.value);
    },
    cancel(reason) {
      release();
      return reader.cancel(reason);
    },
  });

  return new Response(stream, {
    headers: {
      // Anything but an audio type the server names is read as one anyway, so no HTML is ever rendered.
      "Content-Type": /^audio\//i.test(contentType) ? contentType : "audio/wav",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
