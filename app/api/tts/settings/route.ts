import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { readSpeechSettings, writeSpeechSettings } from "@/lib/tts-settings-file";
import { readSpeechSettingsDraft } from "@/lib/tts-settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Settings › General's Text to speech: the OpenAI-compatible server the Listen
// action speaks through (lib/tts-settings-file.ts). An empty URL turns the
// feature off. Every page reads it on load, so the change reaches them at once.

function errorResponse(error: unknown) {
  return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
}

export async function GET() {
  return NextResponse.json(readSpeechSettings());
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  // A body that is not a settings object is refused, not read as "everything
  // empty": that would silently turn Listen off with a 200.
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Expected a settings object" }, { status: 400 });
  }
  const draft = body as { url?: unknown; model?: unknown; voice?: unknown; preProcess?: unknown };
  const read = readSpeechSettingsDraft({
    url: typeof draft.url === "string" ? draft.url : "",
    model: typeof draft.model === "string" ? draft.model : "",
    voice: typeof draft.voice === "string" ? draft.voice : "",
    preProcess: draft.preProcess === true,
  });
  if (!read.ok) {
    return NextResponse.json(
      { error: read.reason === "unsupported-scheme" ? "The address must start with http:// or https://" : "Invalid speech server address" },
      { status: 400 },
    );
  }
  try {
    return NextResponse.json(writeSpeechSettings(read.settings));
  } catch (error) {
    return errorResponse(error);
  }
}
