import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";
import {
  EMPTY_SPEECH_SETTINGS,
  parseSpeechSettings,
  ttsSettingsFileName,
  type SpeechSettings,
} from "./tts-settings";

// The Listen settings of Settings › General, in `<agentDir>/pi-web-tts.json`
// (lib/tts-settings.ts has the shapes and checks). The file is pi-web's own,
// written only by its route and read only by the speech route, so a corrupt
// file reads as "not configured" rather than stopping a page from loading.

type StoredSpeechSettings = Record<string, unknown>;

export function getSpeechSettingsPath(agentDir = getAgentDir()): string {
  return join(agentDir, ttsSettingsFileName());
}

/** A file that parses but does not hold a settings object. */
export class SpeechSettingsFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeechSettingsFileError";
  }
}

let cachedRead: { path: string; mtimeMs: number; settings: SpeechSettings } | null = null;

function readStoredSettings(settingsPath: string): StoredSpeechSettings {
  if (!existsSync(settingsPath)) return {};
  const parsed: unknown = JSON.parse(readFileSync(settingsPath, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SpeechSettingsFileError("Invalid speech settings: expected an object");
  }
  return parsed as StoredSpeechSettings;
}

/**
 * The saved settings. A missing file, or one this build cannot parse, reads as
 * off: Listen stays away instead of failing on every play. The parse is cached
 * by the file's mtime, because every Listen checks it.
 */
export function readSpeechSettings(settingsPath = getSpeechSettingsPath()): SpeechSettings {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(settingsPath).mtimeMs;
  } catch {
    return { ...EMPTY_SPEECH_SETTINGS };
  }
  if (cachedRead?.path === settingsPath && cachedRead.mtimeMs === mtimeMs) return cachedRead.settings;
  try {
    const settings = parseSpeechSettings(readStoredSettings(settingsPath));
    cachedRead = { path: settingsPath, mtimeMs, settings };
    return settings;
  } catch {
    return { ...EMPTY_SPEECH_SETTINGS };
  }
}

/**
 * The fields a save must keep. A file that does not parse holds nothing this
 * build can keep, and letting it throw would make every save fail (even the
 * one that turns the feature off), while the lenient read would keep saying
 * "off": the panel could never repair it. The path is reported to the caller
 * so the file can be backed up beside the new one.
 */
function readableStoredSettings(settingsPath: string): StoredSpeechSettings {
  try {
    return readStoredSettings(settingsPath);
  } catch {
    return {};
  }
}

/** Saves the settings, keeping fields this build does not know; the file is written 0600. */
export function writeSpeechSettings(settings: SpeechSettings, settingsPath = getSpeechSettingsPath()): SpeechSettings {
  const stored = readableStoredSettings(settingsPath);
  mkdirSync(dirname(settingsPath), { recursive: true });
  writePrivateFileAtomicSync(settingsPath, JSON.stringify({ ...stored, version: 1, ...settings }, null, 2));
  cachedRead = null;
  return readSpeechSettings(settingsPath);
}
