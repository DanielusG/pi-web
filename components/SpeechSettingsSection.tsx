"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import { refreshSpeechAvailability } from "@/hooks/useSpeechSettings";
import {
  EMPTY_SPEECH_SETTINGS,
  readSpeechSettingsDraft,
  type SpeechSettings,
} from "@/lib/tts-settings";
import { ConfigButton, ConfigSwitch } from "./SettingsUi";

/**
 * Settings › General's Text to speech (the Android client's own settings
 * section): the OpenAI-compatible server the Listen action speaks through,
 * its model and voice, and the server-side rewrite switch. The address is the
 * one this machine reaches; an empty one turns the feature off. The values
 * live server-side (`/api/tts/settings`, `lib/tts-settings-file.ts`), because
 * every browser page talks to the same speech server through Pi Web. Saving
 * needs no chat reload: the action's visibility comes from
 * `refreshSpeechAvailability()`, not from the session.
 */
export function SpeechSettingsSection() {
  const { t } = useI18n();
  const baseId = useId();
  const [stored, setStored] = useState<SpeechSettings | null>(null);
  const [draft, setDraft] = useState<SpeechSettings>(EMPTY_SPEECH_SETTINGS);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  /** A failed read: the fields stay disabled (an empty draft would overwrite the real file), and Retry asks again. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    void fetch("/api/tts/settings", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as Partial<SpeechSettings>;
        if (cancelled) return;
        const next: SpeechSettings = {
          url: typeof data.url === "string" ? data.url : "",
          model: typeof data.model === "string" ? data.model : "",
          voice: typeof data.voice === "string" ? data.voice : "",
          preProcess: data.preProcess === true,
        };
        setStored(next);
        setDraft(next);
      })
      .catch(() => {
        // Never the raw exception: it is English on every locale.
        if (!cancelled) setLoadFailed(true);
      });
    return () => { cancelled = true; };
  }, [loadAttempt]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 1500);
    return () => clearTimeout(timer);
  }, [saved]);

  const update = <K extends keyof SpeechSettings>(key: K, value: SpeechSettings[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    // A second submit while the first is in flight would race its answer.
    if (saving) return;
    const read = readSpeechSettingsDraft(draft);
    if (!read.ok) {
      // Both refusals read the same to someone typing an address; the route keeps the exact reason.
      setError(t("settings.ttsInvalidUrl"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/tts/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(read.settings),
      });
      const data = await response.json() as Partial<SpeechSettings> & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      const next: SpeechSettings = {
        url: typeof data.url === "string" ? data.url : read.settings.url,
        model: typeof data.model === "string" ? data.model : read.settings.model,
        voice: typeof data.voice === "string" ? data.voice : read.settings.voice,
        preProcess: data.preProcess === true,
      };
      setStored(next);
      setDraft(next);
      setSaved(true);
      refreshSpeechAvailability();
    } catch (cause) {
      setError(t("settings.ttsSaveFailed", { message: cause instanceof Error ? cause.message : String(cause) }));
    } finally {
      setSaving(false);
    }
  };

  const disabled = stored === null;
  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.tts")}</h3>
      <p className="settings-general-description">{t("settings.ttsDescription")}</p>
      <form className="settings-chat-options" onSubmit={save}>
        <label className="settings-chat-option settings-tts-field" htmlFor={`${baseId}-url`}>
          <span>{t("settings.ttsUrl")}</span>
          <input
            id={`${baseId}-url`}
            className="settings-tts-input"
            // Not type="url": it would reject the bare `host:port` form the
            // normalizer accepts, before save() could add the scheme.
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder={t("settings.ttsUrlPlaceholder")}
            value={draft.url}
            disabled={disabled || saving}
            onChange={(event) => update("url", event.target.value)}
          />
        </label>
        <div className="settings-tts-pair">
          <label className="settings-chat-option settings-tts-field" htmlFor={`${baseId}-model`}>
            <span>{t("settings.ttsModel")}</span>
            <input
              id={`${baseId}-model`}
              className="settings-tts-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder={t("settings.ttsModelPlaceholder")}
              value={draft.model}
              disabled={disabled || saving}
              onChange={(event) => update("model", event.target.value)}
            />
          </label>
          <label className="settings-chat-option settings-tts-field" htmlFor={`${baseId}-voice`}>
            <span>{t("settings.ttsVoice")}</span>
            <input
              id={`${baseId}-voice`}
              className="settings-tts-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder={t("settings.ttsVoicePlaceholder")}
              value={draft.voice}
              disabled={disabled || saving}
              onChange={(event) => update("voice", event.target.value)}
            />
          </label>
        </div>
        <div className="settings-chat-option settings-chat-switch-option">
          <span>{t("settings.ttsPreProcess")}</span>
          <ConfigSwitch
            checked={draft.preProcess}
            disabled={disabled || saving}
            label={t("settings.ttsPreProcess")}
            describedBy={`${baseId}-preprocess-description`}
            onChange={(preProcess) => update("preProcess", preProcess)}
          />
        </div>
        <p id={`${baseId}-preprocess-description`} className="settings-general-description">
          {t("settings.ttsPreProcessDescription")}
        </p>
        <div className="settings-tts-footer">
          <span className="settings-general-description">{t("settings.ttsEmptyUrl")}</span>
          <ConfigButton type="submit" size="small" disabled={disabled || saving}>
            {saved ? t("settings.ttsSaved") : t("settings.ttsSave")}
          </ConfigButton>
        </div>
        {error && <p role="alert" className="settings-general-error">{error}</p>}
        {loadFailed && (
          <p role="alert" className="settings-general-error">
            {t("settings.ttsLoadFailed")}{" "}
            <ConfigButton type="button" size="small" onClick={() => setLoadAttempt((count) => count + 1)}>
              {t("settings.ttsRetry")}
            </ConfigButton>
          </p>
        )}
      </form>
    </section>
  );
}
