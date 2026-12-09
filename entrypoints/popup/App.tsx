import iconUrl from '@/assets/webflex-icon.svg';
import { useEffect, useRef, useState } from 'react';
import { TRANSLATIONS, UI_LANG_STORAGE_KEY, type UiLanguage } from '@/utils/i18n';
import {
  AUDIO_PRESETS,
  CHANNEL_MODE_OPTIONS,
  DEFAULT_SETTINGS,
  DENOISE_MODEL_OPTIONS,
  isAudioProcessingNeeded,
  type AudioPreset,
  type DenoiserStatus,
  type TabStatusResponse,
  type WebFlexSettings,
} from '@/utils/types';

const SPEED_PRESETS = [0.5, 1, 1.5, 2, 3, 4, 8, 16];
const VOLUME_PRESETS = [100, 200, 400, 600, 1000];

function formatDb(val: number): string {
  if (val > 0) return `+${val} dB`;
  return `${val} dB`;
}

function App() {
  const [lang, setLang] = useState<UiLanguage>('ar');
  const [tabId, setTabId] = useState<number | null>(null);
  const [settings, setSettings] = useState<WebFlexSettings>(DEFAULT_SETTINGS);
  const [videoCount, setVideoCount] = useState<number>(0);
  const [audioActive, setAudioActive] = useState<boolean>(false);
  const [denoiserStatus, setDenoiserStatus] = useState<DenoiserStatus>('idle');
  const [globalEnabled, setGlobalEnabled] = useState<boolean>(false);
  const [hostname, setHostname] = useState<string>('');
  const [rememberedHost, setRememberedHost] = useState<boolean>(false);
  const [supportedPage, setSupportedPage] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>('');

  const settingsRef = useRef<WebFlexSettings>(DEFAULT_SETTINGS);
  const offscreenActiveRef = useRef<boolean>(false);
  const audioStartingRef = useRef<Promise<void> | null>(null);
  const tabIdRef = useRef<number | null>(null);

  const t = TRANSLATIONS[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    tabIdRef.current = tabId;
  }, [tabId]);

  useEffect(() => {
    const onMessage = (msg: unknown) => {
      const m = msg as { type?: string; tabId?: number; status?: DenoiserStatus } | undefined;
      if (m?.type === 'DENOISER_STATUS_CHANGED' && m.status && m.tabId === tabIdRef.current) {
        setDenoiserStatus(m.status);
      }
    };
    browser.runtime.onMessage.addListener(onMessage);
    return () => {
      browser.runtime.onMessage.removeListener(onMessage);
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      let activeLang: UiLanguage = 'ar';
      try {
        const storedLang = await browser.storage.local.get(UI_LANG_STORAGE_KEY);
        const saved = storedLang[UI_LANG_STORAGE_KEY];
        if (mounted && (saved === 'ar' || saved === 'en')) {
          activeLang = saved;
          setLang(saved);
        }
      } catch {
        // Ignore storage read errors
      }

      const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!activeTab?.id || !mounted) return;

      setTabId(activeTab.id);
      tabIdRef.current = activeTab.id;

      try {
        const status = (await browser.runtime.sendMessage({
          type: 'GET_TAB_STATUS',
          tabId: activeTab.id,
          url: activeTab.url,
        })) as TabStatusResponse | undefined;

        if (status && mounted) {
          setSettings(status.settings);
          settingsRef.current = status.settings;
          setVideoCount(status.videoCount);
          setAudioActive(status.audioActive);
          offscreenActiveRef.current = status.offscreenAudioActive;
          setDenoiserStatus(status.denoiserStatus ?? 'idle');
          setGlobalEnabled(status.globalEnabled);
          setHostname(status.hostname);
          setRememberedHost(status.rememberedRightClick);
          setSupportedPage(status.supportedPage);
        }
      } catch {
        if (mounted) {
          setErrorMsg(TRANSLATIONS[activeLang].connectionError);
        }
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  const handleToggleLanguage = async () => {
    const nextLang: UiLanguage = lang === 'ar' ? 'en' : 'ar';
    setLang(nextLang);
    try {
      await browser.storage.local.set({ [UI_LANG_STORAGE_KEY]: nextLang });
    } catch {
      // Ignore storage write errors
    }
  };

  const ensureAudioCaptureStarted = async (targetTabId: number, latestSettings: WebFlexSettings) => {
    if (offscreenActiveRef.current) return;

    if (audioStartingRef.current) {
      await audioStartingRef.current;
      return;
    }

    audioStartingRef.current = (async () => {
      try {
        const canTabCapture =
          typeof browser.tabCapture?.getMediaStreamId === 'function' &&
          typeof browser.offscreen !== 'undefined';

        if (!canTabCapture) {
          await browser.runtime.sendMessage({
            type: 'ENABLE_FALLBACK_AUDIO',
            tabId: targetTabId,
            settings: latestSettings,
          });
          setAudioActive(true);
          return;
        }

        const streamId = await browser.tabCapture.getMediaStreamId({ targetTabId });
        if (!streamId) {
          throw new Error('No streamId returned');
        }

        const res = await browser.runtime.sendMessage({
          type: 'START_TAB_AUDIO',
          tabId: targetTabId,
          streamId,
          settings: settingsRef.current,
        });

        if (res?.offscreenAudioActive) {
          offscreenActiveRef.current = true;
        }
        if (res?.denoiserStatus) {
          setDenoiserStatus(res.denoiserStatus);
        }
        if (res?.ok || res?.fallback) {
          setAudioActive(true);
        }
      } catch {
        await browser.runtime.sendMessage({
          type: 'ENABLE_FALLBACK_AUDIO',
          tabId: targetTabId,
          settings: settingsRef.current,
        });
        setAudioActive(true);
      } finally {
        audioStartingRef.current = null;
      }
    })();

    await audioStartingRef.current;
  };

  const applyPatch = async (patch: Partial<WebFlexSettings>) => {
    if (!tabId) return;

    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    setErrorMsg('');

    const touchesAudio =
      'volume' in patch ||
      'bass' in patch ||
      'clarity' in patch ||
      'sharpness' in patch ||
      'deHarsh' in patch ||
      'limiter' in patch ||
      'levelerEnabled' in patch ||
      'channelMode' in patch ||
      'denoiseEnabled' in patch ||
      'denoiseModel' in patch ||
      'denoiseStrength' in patch;

    if (touchesAudio && isAudioProcessingNeeded(next) && !offscreenActiveRef.current) {
      await ensureAudioCaptureStarted(tabId, next);
    }

    const res = await browser.runtime.sendMessage({
      type: 'UPDATE_TAB_SETTINGS',
      tabId,
      settings: settingsRef.current,
    });

    if (typeof res?.offscreenAudioActive === 'boolean') {
      offscreenActiveRef.current = res.offscreenAudioActive;
    }
    if (typeof res?.audioActive === 'boolean') {
      setAudioActive(res.audioActive);
    }
    if (res?.denoiserStatus) {
      setDenoiserStatus(res.denoiserStatus);
    }
  };

  const handleToggleGlobalMode = async (enabled: boolean) => {
    if (!tabId) return;
    setGlobalEnabled(enabled);

    if (enabled && isAudioProcessingNeeded(settingsRef.current) && !offscreenActiveRef.current) {
      await ensureAudioCaptureStarted(tabId, settingsRef.current);
    }

    const res = await browser.runtime.sendMessage({
      type: 'SET_GLOBAL_MODE',
      enabled,
      tabId,
      settings: settingsRef.current,
    });

    if (typeof res?.globalEnabled === 'boolean') {
      setGlobalEnabled(res.globalEnabled);
    }
  };

  const handleApplyAudioPreset = (preset: AudioPreset) => {
    const patch: Partial<WebFlexSettings> = {
      bass: preset.bass,
      clarity: preset.clarity,
      sharpness: preset.sharpness,
      deHarsh: preset.deHarsh ?? 0,
    };
    if (typeof preset.denoiseEnabled === 'boolean') {
      patch.denoiseEnabled = preset.denoiseEnabled;
    }
    if (typeof preset.denoiseStrength === 'number') {
      patch.denoiseStrength = preset.denoiseStrength;
    }
    if (typeof preset.levelerEnabled === 'boolean') {
      patch.levelerEnabled = preset.levelerEnabled;
    }
    void applyPatch(patch);
  };

  const handleResetAudio = () => {
    void applyPatch({
      volume: 100,
      bass: 0,
      clarity: 0,
      sharpness: 0,
      deHarsh: 0,
      limiter: true,
      levelerEnabled: false,
      channelMode: 'stereo',
      denoiseEnabled: false,
      denoiseModel: 'dfn3',
      denoiseStrength: 80,
    });
  };

  const handleToggleRememberHost = async (checked: boolean) => {
    if (!tabId || !hostname) return;
    setRememberedHost(checked);
    await browser.runtime.sendMessage({
      type: 'TOGGLE_REMEMBER_RIGHT_CLICK',
      hostname,
      remember: checked,
      tabId,
    });
    if (checked && !settingsRef.current.unlockRightClick) {
      setSettings((prev) => ({ ...prev, unlockRightClick: true }));
      settingsRef.current = { ...settingsRef.current, unlockRightClick: true };
    }
  };

  const handleResetAll = async () => {
    if (!tabId) return;
    const res = await browser.runtime.sendMessage({
      type: 'RESET_TAB_ALL',
      tabId,
    });
    if (res?.settings) {
      settingsRef.current = res.settings;
      setSettings(res.settings);
    } else {
      settingsRef.current = DEFAULT_SETTINGS;
      setSettings(DEFAULT_SETTINGS);
    }
    offscreenActiveRef.current = false;
    setAudioActive(false);
    setDenoiserStatus('idle');
    if (rememberedHost && hostname) {
      await handleToggleRememberHost(false);
    }
  };

  const version = browser.runtime.getManifest().version || '1.0.1';
  const volumeSeverityClass =
    settings.volume >= 600 ? 'hot' : settings.volume > 200 ? 'warm' : '';
  const limiterForced = settings.volume > 100;
  const effectiveLimiterChecked = settings.limiter || limiterForced;

  const statusPillClass =
    denoiserStatus === 'dfn3' || denoiserStatus === 'dpdfnet' || denoiserStatus === 'gtcrn'
      ? 'success'
      : denoiserStatus === 'bypassed' || denoiserStatus === 'unavailable'
        ? 'warm'
        : '';

  return (
    <div className="wf-container">
      {/* Header */}
      <header className="wf-header">
        <div className="wf-brand">
          <img src={iconUrl} alt="WebFlex" className="wf-logo-img" />
          <div className="wf-title-wrap">
            <h1>WebFlex</h1>
            <div className="wf-host">{hostname || t.subtitleFallback}</div>
          </div>
        </div>
        <div className="wf-header-actions">
          <button
            type="button"
            className="wf-lang-btn"
            onClick={() => void handleToggleLanguage()}
            title={t.langSwitchTitle}
            aria-label={t.langSwitchTitle}
          >
            <span aria-hidden="true">🌐</span>
            <span>{t.langBadge}</span>
          </button>
          <button
            type="button"
            className="wf-reset-all"
            onClick={() => void handleResetAll()}
            disabled={!supportedPage}
          >
            {t.resetAll}
          </button>
        </div>
      </header>

      {/* Global Save & Apply Across All Sites */}
      <div className={`wf-global-bar ${globalEnabled ? 'active' : ''}`}>
        <div className="wf-toggle-text">
          <span className="wf-toggle-title">{t.globalTitle}</span>
          <span className="wf-toggle-desc">{globalEnabled ? t.globalDescOn : t.globalDescOff}</span>
        </div>
        <label className="wf-switch">
          <input
            type="checkbox"
            checked={globalEnabled}
            onChange={(e) => void handleToggleGlobalMode(e.target.checked)}
          />
          <span className="wf-switch-slider" />
        </label>
      </div>

      {!supportedPage && <div className="wf-notice">{t.restrictedNotice}</div>}

      {errorMsg && <div className="wf-notice">{errorMsg}</div>}

      {/* Card 1: Video Speed */}
      <section className={`wf-card ${!supportedPage ? 'disabled' : ''}`}>
        <div className="wf-card-head">
          <div className="wf-card-title">
            <span className="wf-icon">⚡</span>
            <span>{t.speedTitle}</span>
          </div>
          <div className="wf-badges">
            <span className="wf-pill">
              {videoCount > 0 ? t.videosCount(videoCount) : t.includesFrames}
            </span>
            <span className={`wf-pill ${settings.speed !== 1 ? 'active' : ''}`}>
              {settings.speed.toFixed(2)}x
            </span>
          </div>
        </div>

        <div className="wf-slider-row">
          <div className="wf-range-wrap">
            <button
              type="button"
              className="wf-mini-btn"
              onClick={() =>
                void applyPatch({
                  speed: Math.max(0.25, Number((settings.speed - 0.25).toFixed(2))),
                })
              }
            >
              -0.25
            </button>
            <input
              type="range"
              className="wf-range"
              min={0.25}
              max={8}
              step={0.05}
              value={Math.min(8, settings.speed)}
              onChange={(e) => void applyPatch({ speed: parseFloat(e.target.value) })}
            />
            <button
              type="button"
              className="wf-mini-btn"
              onClick={() =>
                void applyPatch({
                  speed: Math.min(16, Number((settings.speed + 0.25).toFixed(2))),
                })
              }
            >
              +0.25
            </button>
          </div>
        </div>

        <div className="wf-chips">
          {SPEED_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={`wf-chip ${Math.abs(settings.speed - preset) < 0.01 ? 'active' : ''}`}
              onClick={() => void applyPatch({ speed: preset })}
            >
              {preset}x
            </button>
          ))}
        </div>
      </section>

      {/* Card 2: Volume 1000% + Neural Denoiser + Channel Fix + EQ + Clean Loudness */}
      <section className={`wf-card ${!supportedPage ? 'disabled' : ''}`}>
        <div className="wf-card-head">
          <div className="wf-card-title">
            <span className="wf-icon audio">🔊</span>
            <span>{t.audioTitle}</span>
          </div>
          <div className="wf-badges">
            {audioActive && <span className="wf-pill success">{t.activeBadge}</span>}
            <button type="button" className="wf-mini-btn" onClick={handleResetAudio}>
              {t.resetAudio}
            </button>
          </div>
        </div>

        {/* Volume Booster 0% - 1000% */}
        <div className="wf-slider-row">
          <div className="wf-slider-label">
            <span>{t.volumeLabel}</span>
            <span
              className={`wf-pill ${volumeSeverityClass || (settings.volume !== 100 ? 'active' : '')}`}
            >
              {settings.volume}%
            </span>
          </div>
          <input
            type="range"
            className={`wf-range ${volumeSeverityClass}`}
            min={0}
            max={1000}
            step={10}
            value={settings.volume}
            onChange={(e) => void applyPatch({ volume: Number(e.target.value) })}
          />
          <div className="wf-chips">
            {VOLUME_PRESETS.map((vol) => (
              <button
                key={vol}
                type="button"
                className={`wf-chip ${vol > 200 ? 'boost' : ''} ${settings.volume === vol ? 'active' : ''}`}
                onClick={() => void applyPatch({ volume: vol })}
              >
                {vol}%
              </button>
            ))}
          </div>
        </div>

        {/* Neural Noise Reduction */}
        <div className="wf-eq-box">
          <div className="wf-eq-header">
            <span>{t.denoiseHeader}</span>
          </div>

          <div className="wf-toggle-row">
            <span className="wf-toggle-title">{t.denoiseToggleLabel}</span>
            <label className="wf-switch">
              <input
                type="checkbox"
                checked={settings.denoiseEnabled}
                onChange={(e) => void applyPatch({ denoiseEnabled: e.target.checked })}
              />
              <span className="wf-switch-slider" />
            </label>
          </div>

          <div className="wf-slider-row">
            <div className="wf-slider-label">
              <span>{t.denoiseStrengthLabel}</span>
              <span className="wf-val">{settings.denoiseStrength}%</span>
            </div>
            <input
              type="range"
              className="wf-range"
              min={0}
              max={100}
              step={5}
              value={settings.denoiseStrength}
              onChange={(e) => void applyPatch({ denoiseStrength: Number(e.target.value) })}
            />
          </div>

          <div className="wf-slider-row">
            <div className="wf-slider-label">
              <span>{t.denoiseModelLabel}</span>
            </div>
            <div className="wf-chips">
              {DENOISE_MODEL_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`wf-chip ${settings.denoiseModel === opt.id ? 'active' : ''}`}
                  onClick={() => void applyPatch({ denoiseModel: opt.id })}
                >
                  {t.denoiseModels[opt.id]}
                </button>
              ))}
            </div>
          </div>

          <div className="wf-status-line">
            <span>{t.denoiseStatusPrefix}</span>
            <span className={`wf-pill ${statusPillClass}`}>{t.denoiseStatus[denoiserStatus]}</span>
          </div>

          {denoiserStatus === 'unavailable' && (
            <div className="wf-status-note">{t.denoiseUnavailableNote}</div>
          )}
        </div>

        {/* Channel Fixer: Mono / Copy Left / Copy Right */}
        <div className="wf-eq-box">
          <div className="wf-eq-header">
            <span>{t.channelFixHeader}</span>
          </div>
          <div className="wf-chips">
            {CHANNEL_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`wf-chip ${settings.channelMode === opt.id ? 'active' : ''}`}
                onClick={() => void applyPatch({ channelMode: opt.id })}
              >
                {t.channels[opt.id]}
              </button>
            ))}
          </div>
        </div>

        {/* Bass + Clarity + Sharpness + De-Harsh + Leveler + Limiter (always active even at 1000%) */}
        <div className="wf-eq-box">
          <div className="wf-eq-header">
            <span>{t.eqHeader}</span>
          </div>

          <div className="wf-chips">
            {AUDIO_PRESETS.map((preset) => {
              const isSelected =
                settings.bass === preset.bass &&
                settings.clarity === preset.clarity &&
                settings.sharpness === preset.sharpness &&
                settings.deHarsh === (preset.deHarsh ?? 0) &&
                (preset.denoiseEnabled === undefined ||
                  settings.denoiseEnabled === preset.denoiseEnabled) &&
                (preset.levelerEnabled === undefined ||
                  settings.levelerEnabled === preset.levelerEnabled);
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`wf-chip ${isSelected ? 'active' : ''}`}
                  onClick={() => handleApplyAudioPreset(preset)}
                >
                  {t.presets[preset.id]}
                </button>
              );
            })}
          </div>

          <div className="wf-slider-row">
            <div className="wf-slider-label">
              <span>{t.bassLabel}</span>
              <span className="wf-val">{formatDb(settings.bass)}</span>
            </div>
            <input
              type="range"
              className="wf-range"
              min={-15}
              max={15}
              step={1}
              value={settings.bass}
              onChange={(e) => void applyPatch({ bass: Number(e.target.value) })}
            />
          </div>

          <div className="wf-slider-row">
            <div className="wf-slider-label">
              <span>{t.sharpnessLabel}</span>
              <span className="wf-val">{formatDb(settings.sharpness)}</span>
            </div>
            <input
              type="range"
              className="wf-range"
              min={-15}
              max={15}
              step={1}
              value={settings.sharpness}
              onChange={(e) => void applyPatch({ sharpness: Number(e.target.value) })}
            />
            <div className="wf-scale-hints">
              <span>{t.sharpnessMin}</span>
              <span>{t.sharpnessMax}</span>
            </div>
          </div>

          <div className="wf-slider-row">
            <div className="wf-slider-label">
              <span>{t.deHarshLabel}</span>
              <span className="wf-val">{formatDb(settings.deHarsh)}</span>
            </div>
            <input
              type="range"
              className="wf-range"
              min={-6}
              max={0}
              step={0.5}
              value={settings.deHarsh}
              onChange={(e) => void applyPatch({ deHarsh: Number(e.target.value) })}
            />
          </div>

          <div className="wf-slider-row">
            <div className="wf-slider-label">
              <span>{t.clarityLabel}</span>
              <span className="wf-val">{formatDb(settings.clarity)}</span>
            </div>
            <input
              type="range"
              className="wf-range"
              min={-12}
              max={12}
              step={1}
              value={settings.clarity}
              onChange={(e) => void applyPatch({ clarity: Number(e.target.value) })}
            />
          </div>

          <div className="wf-toggle-row">
            <span className="wf-toggle-desc">{t.levelerLabel}</span>
            <label className="wf-switch">
              <input
                type="checkbox"
                checked={settings.levelerEnabled}
                onChange={(e) => void applyPatch({ levelerEnabled: e.target.checked })}
              />
              <span className="wf-switch-slider blue" />
            </label>
          </div>

          <div className="wf-toggle-row">
            <div className="wf-toggle-text">
              <span className="wf-toggle-desc">{t.limiterLabel}</span>
              {limiterForced && <span className="wf-toggle-desc">{t.limiterForcedLabel}</span>}
            </div>
            <label className="wf-switch">
              <input
                type="checkbox"
                checked={effectiveLimiterChecked}
                disabled={limiterForced}
                onChange={(e) => void applyPatch({ limiter: e.target.checked })}
              />
              <span className="wf-switch-slider blue" />
            </label>
          </div>
        </div>
      </section>

      {/* Card 3: Right-Click & Video Options Unlocker */}
      <section className={`wf-card ${!supportedPage ? 'disabled' : ''}`}>
        <div className="wf-card-head">
          <div className="wf-card-title">
            <span className="wf-icon unblock">🖱️</span>
            <span>{t.rightClickTitle}</span>
          </div>
          {settings.unlockRightClick && (
            <span className="wf-pill success">{t.rightClickEnabled}</span>
          )}
        </div>

        <div className="wf-toggle-row">
          <div className="wf-toggle-text">
            <span className="wf-toggle-title">{t.rightClickSubTitle}</span>
            <span className="wf-toggle-desc">{t.rightClickDesc}</span>
          </div>
          <label className="wf-switch">
            <input
              type="checkbox"
              checked={settings.unlockRightClick}
              onChange={(e) => void applyPatch({ unlockRightClick: e.target.checked })}
            />
            <span className="wf-switch-slider" />
          </label>
        </div>

        {hostname && (
          <label className="wf-checkbox-row">
            <input
              type="checkbox"
              checked={rememberedHost}
              onChange={(e) => void handleToggleRememberHost(e.target.checked)}
            />
            <span>{t.rememberHost(hostname)}</span>
          </label>
        )}
      </section>

      {/* Footer: Developer Info & Version */}
      <footer className="wf-footer">
        <div className="wf-footer-top">
          <span className="wf-footer-dev">{t.developerLabel}</span>
          <span className="wf-pill">v{version}</span>
        </div>
        <div className="wf-footer-links">
          <a className="wf-footer-link" href="mailto:Hossam.Majrashi@gmail.com">
            Hossam.Majrashi@gmail.com
          </a>
          <a
            className="wf-footer-link"
            href="https://hossam-majrashi.github.io/Works/"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t.websiteLabel}
          </a>
        </div>
      </footer>
    </div>
  );
}

export default App;
