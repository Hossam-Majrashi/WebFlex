import {
  DEFAULT_SETTINGS,
  GLOBAL_CONFIG_KEY,
  REMEMBERED_HOSTS_KEY,
  isAudioProcessingNeeded,
  sanitizeSettings,
  type DenoiserStatus,
  type GlobalConfig,
  type WebFlexSettings,
} from '@/utils/types';

const SESSION_STATE_KEY = 'webflex_session_state';

const tabStates = new Map<number, WebFlexSettings>();
const audioActiveTabs = new Set<number>();
const fallbackAudioTabs = new Set<number>();
const tabDenoiserStatus = new Map<number, DenoiserStatus>();

let creatingOffscreen: Promise<void> | null = null;
let globalConfigCache: GlobalConfig | null = null;
let sessionLoaded = false;
let sessionLoadPromise: Promise<void> | null = null;

interface PersistedSessionState {
  tabStates?: Record<string, Partial<WebFlexSettings>>;
  audioActiveTabs?: number[];
  fallbackAudioTabs?: number[];
  tabDenoiserStatus?: Record<string, DenoiserStatus>;
}

const VALID_DENOISER_STATUSES = new Set<DenoiserStatus>([
  'idle',
  'dfn3',
  'dpdfnet',
  'gtcrn',
  'bypassed',
  'unavailable',
]);

function hasSessionStorage(): boolean {
  return typeof browser.storage?.session !== 'undefined';
}

async function persistSessionState(): Promise<void> {
  if (!hasSessionStorage()) return;
  try {
    const serializedTabStates: Record<string, WebFlexSettings> = {};
    for (const [tid, s] of tabStates.entries()) {
      serializedTabStates[String(tid)] = s;
    }
    const serializedStatuses: Record<string, DenoiserStatus> = {};
    for (const [tid, st] of tabDenoiserStatus.entries()) {
      serializedStatuses[String(tid)] = st;
    }
    const payload: PersistedSessionState = {
      tabStates: serializedTabStates,
      audioActiveTabs: Array.from(audioActiveTabs),
      fallbackAudioTabs: Array.from(fallbackAudioTabs),
      tabDenoiserStatus: serializedStatuses,
    };
    await browser.storage.session.set({ [SESSION_STATE_KEY]: payload });
  } catch {
    // Ignore session persistence errors
  }
}

async function reconcileOffscreenActiveTabs(): Promise<boolean> {
  try {
    const res = (await browser.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_PING',
    })) as { ok?: boolean; activeTabIds?: unknown } | undefined;
    if (res?.ok && Array.isArray(res.activeTabIds)) {
      audioActiveTabs.clear();
      for (const id of res.activeTabIds) {
        if (typeof id === 'number') {
          audioActiveTabs.add(id);
        }
      }
      return true;
    }
  } catch {
    // No active offscreen document responding; clear stale capture flags if offscreen API exists
    if (browser.offscreen) {
      audioActiveTabs.clear();
      return true;
    }
  }
  return false;
}

async function ensureSessionStateLoaded(): Promise<void> {
  if (sessionLoaded) return;
  if (sessionLoadPromise) {
    await sessionLoadPromise;
    return;
  }

  sessionLoadPromise = (async () => {
    if (hasSessionStorage()) {
      try {
        const res = await browser.storage.session.get(SESSION_STATE_KEY);
        const raw = res[SESSION_STATE_KEY] as PersistedSessionState | undefined;
        if (raw && typeof raw === 'object') {
          if (raw.tabStates && typeof raw.tabStates === 'object') {
            for (const [k, v] of Object.entries(raw.tabStates)) {
              const tid = Number(k);
              if (Number.isInteger(tid) && !tabStates.has(tid)) {
                tabStates.set(tid, sanitizeSettings(v));
              }
            }
          }
          if (Array.isArray(raw.audioActiveTabs)) {
            for (const tid of raw.audioActiveTabs) {
              if (typeof tid === 'number') audioActiveTabs.add(tid);
            }
          }
          if (Array.isArray(raw.fallbackAudioTabs)) {
            for (const tid of raw.fallbackAudioTabs) {
              if (typeof tid === 'number') fallbackAudioTabs.add(tid);
            }
          }
          if (raw.tabDenoiserStatus && typeof raw.tabDenoiserStatus === 'object') {
            for (const [k, st] of Object.entries(raw.tabDenoiserStatus)) {
              const tid = Number(k);
              if (
                Number.isInteger(tid) &&
                !tabDenoiserStatus.has(tid) &&
                VALID_DENOISER_STATUSES.has(st)
              ) {
                tabDenoiserStatus.set(tid, st);
              }
            }
          }
        }
      } catch {
        // Fall back to in-memory only
      }
    }

    const reconciled = await reconcileOffscreenActiveTabs();
    sessionLoaded = true;
    if (reconciled) {
      await persistSessionState();
    }
  })();

  try {
    await sessionLoadPromise;
  } finally {
    sessionLoadPromise = null;
  }
}

function getHostname(url?: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname;
    }
    return '';
  } catch {
    return '';
  }
}

function isSupportedUrl(url?: string): boolean {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://') || url.startsWith('file://');
}

async function getGlobalConfig(): Promise<GlobalConfig> {
  if (globalConfigCache) return globalConfigCache;

  const result = await browser.storage.local.get(GLOBAL_CONFIG_KEY);
  const raw = result[GLOBAL_CONFIG_KEY] as Partial<GlobalConfig> | undefined;
  globalConfigCache = {
    enabled: Boolean(raw?.enabled),
    settings: sanitizeSettings(raw?.settings ?? DEFAULT_SETTINGS),
  };
  return globalConfigCache;
}

async function saveGlobalConfig(next: GlobalConfig): Promise<GlobalConfig> {
  const normalized: GlobalConfig = {
    enabled: Boolean(next.enabled),
    settings: sanitizeSettings(next.settings),
  };
  globalConfigCache = normalized;
  await browser.storage.local.set({ [GLOBAL_CONFIG_KEY]: normalized });
  return normalized;
}

async function getRememberedHosts(): Promise<string[]> {
  const result = await browser.storage.local.get(REMEMBERED_HOSTS_KEY);
  const raw = result[REMEMBERED_HOSTS_KEY];
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
}

async function isHostRemembered(hostname: string): Promise<boolean> {
  if (!hostname) return false;
  const hosts = await getRememberedHosts();
  return hosts.includes(hostname);
}

async function setHostRemembered(hostname: string, remember: boolean): Promise<boolean> {
  if (!hostname) return false;
  const hosts = await getRememberedHosts();
  const next = remember
    ? Array.from(new Set([...hosts, hostname]))
    : hosts.filter((h) => h !== hostname);
  await browser.storage.local.set({ [REMEMBERED_HOSTS_KEY]: next });
  return remember;
}

async function getOrInitTabSettings(tabId: number, url?: string): Promise<WebFlexSettings> {
  await ensureSessionStateLoaded();
  const globalCfg = await getGlobalConfig();
  if (globalCfg.enabled) {
    tabStates.set(tabId, globalCfg.settings);
    void persistSessionState();
    return globalCfg.settings;
  }

  const existing = tabStates.get(tabId);
  if (existing) {
    const migrated = sanitizeSettings(existing);
    tabStates.set(tabId, migrated);
    return migrated;
  }

  const hostname = getHostname(url);
  const remembered = await isHostRemembered(hostname);
  const initial: WebFlexSettings = {
    ...DEFAULT_SETTINGS,
    unlockRightClick: remembered,
  };
  tabStates.set(tabId, initial);
  void persistSessionState();
  return initial;
}

function shouldUseFallbackAudioForTab(
  tabId: number,
  settings: WebFlexSettings,
  globalEnabled: boolean,
): boolean {
  if (audioActiveTabs.has(tabId)) return false;
  if (fallbackAudioTabs.has(tabId)) return true;
  return globalEnabled && isAudioProcessingNeeded(settings);
}

function setTabDenoiserStatus(tabId: number, status: DenoiserStatus): void {
  tabDenoiserStatus.set(tabId, status);
  void persistSessionState();
  browser.runtime
    .sendMessage({ type: 'DENOISER_STATUS_CHANGED', tabId, status })
    .catch(() => {});
}

async function ensureOffscreenDocument(): Promise<void> {
  if (!browser.offscreen) {
    throw new Error('Offscreen API unavailable');
  }

  const offscreenUrl = browser.runtime.getURL('/offscreen.html');

  if (typeof browser.runtime.getContexts === 'function') {
    const contexts = await browser.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl],
    });
    if (contexts.length > 0) return;
  } else if (
    typeof browser.offscreen.hasDocument === 'function' &&
    (await browser.offscreen.hasDocument())
  ) {
    return;
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = (async () => {
    await browser.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['USER_MEDIA'],
      justification:
        'Process tab audio for 1000% volume amplification, neural denoising, and EQ controls.',
    });
    for (let i = 0; i < 15; i++) {
      try {
        const res = await browser.runtime.sendMessage({
          target: 'offscreen',
          type: 'OFFSCREEN_PING',
        });
        if (res?.ok) break;
      } catch {
        // Offscreen listener may still be starting
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  })();

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function stopOffscreenAudio(tabId: number): Promise<void> {
  await ensureSessionStateLoaded();
  if (!audioActiveTabs.has(tabId)) return;
  audioActiveTabs.delete(tabId);
  tabDenoiserStatus.set(tabId, 'idle');
  await persistSessionState();
  try {
    await browser.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_STOP_CAPTURE',
      tabId,
    });
  } catch {
    // Offscreen document may not exist
  }
}

async function ensureContentScriptsInjected(tabId: number): Promise<boolean> {
  if (!browser.scripting?.executeScript) return false;
  try {
    await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['/content-scripts/unblock.js'],
      world: 'MAIN',
    });
    await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['/content-scripts/content.js'],
      world: 'ISOLATED',
    });
    return true;
  } catch {
    return false;
  }
}

async function broadcastToTab(
  tabId: number,
  settings: WebFlexSettings,
  globalEnabled: boolean,
  allowInject = true,
) {
  const useFallbackAudio = shouldUseFallbackAudioForTab(tabId, settings, globalEnabled);
  try {
    await browser.tabs.sendMessage(tabId, {
      type: 'APPLY_PAGE_SETTINGS',
      settings,
      useFallbackAudio,
    });
  } catch {
    if (!allowInject) return;
    const injected = await ensureContentScriptsInjected(tabId);
    if (injected) {
      await browser.tabs
        .sendMessage(tabId, {
          type: 'APPLY_PAGE_SETTINGS',
          settings,
          useFallbackAudio,
        })
        .catch(() => {});
    }
  }
}

async function syncAllTabsWithSettings(settings: WebFlexSettings, globalEnabled: boolean) {
  const audioNeeded = isAudioProcessingNeeded(settings);
  const tabs = await browser.tabs.query({});

  await Promise.all(
    tabs.map(async (tab) => {
      if (typeof tab.id !== 'number' || !isSupportedUrl(tab.url)) return;
      const tid = tab.id;
      tabStates.set(tid, settings);

      if (audioActiveTabs.has(tid)) {
        if (!audioNeeded) {
          await stopOffscreenAudio(tid);
        } else {
          const res = await browser.runtime
            .sendMessage({
              target: 'offscreen',
              type: 'OFFSCREEN_UPDATE_AUDIO',
              tabId: tid,
              settings,
            })
            .catch(() => {
              audioActiveTabs.delete(tid);
              return null;
            });
          if (res?.denoiserStatus) {
            setTabDenoiserStatus(tid, res.denoiserStatus);
          }
        }
      }

      await broadcastToTab(tid, settings, globalEnabled, Boolean(tab.active));
    }),
  );
  await persistSessionState();
}

async function queryTabVideoCount(tabId: number): Promise<number> {
  if (browser.scripting?.executeScript) {
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => document.querySelectorAll('video').length,
      });
      return results.reduce(
        (sum, frameRes) => sum + (typeof frameRes.result === 'number' ? frameRes.result : 0),
        0,
      );
    } catch {
      // Fallback to content script message
    }
  }
  try {
    const res = await browser.tabs.sendMessage(tabId, { type: 'GET_PAGE_INFO' });
    return typeof res?.videoCount === 'number' ? res.videoCount : 0;
  } catch {
    return 0;
  }
}

export default defineBackground(() => {
  void getGlobalConfig();
  void ensureSessionStateLoaded();

  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && GLOBAL_CONFIG_KEY in changes) {
      globalConfigCache = null;
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      await ensureSessionStateLoaded();
      tabStates.delete(tabId);
      fallbackAudioTabs.delete(tabId);
      tabDenoiserStatus.delete(tabId);
      await stopOffscreenAudio(tabId);
      await persistSessionState();
    })();
  });

  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    void (async () => {
      await ensureSessionStateLoaded();
      const globalCfg = await getGlobalConfig();
      if (globalCfg.enabled) {
        tabStates.set(tabId, globalCfg.settings);
        await persistSessionState();
        if (changeInfo.status === 'complete' && tab.url && isSupportedUrl(tab.url)) {
          await broadcastToTab(tabId, globalCfg.settings, true);
        }
        return;
      }

      if (changeInfo.status === 'loading' && changeInfo.url) {
        const hostname = getHostname(changeInfo.url);
        const remembered = await isHostRemembered(hostname);
        const current = tabStates.get(tabId);
        if (current) {
          tabStates.set(tabId, { ...current, unlockRightClick: remembered });
          await persistSessionState();
        }
      }
      if (changeInfo.status === 'complete' && tab.url && isSupportedUrl(tab.url)) {
        const current = tabStates.get(tabId);
        if (current) {
          await broadcastToTab(tabId, current, false);
        }
      }
    })();
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || message.target === 'offscreen') return false;

    switch (message.type) {
      case 'OFFSCREEN_SESSION_ENDED': {
        if (typeof message.tabId === 'number') {
          const tid = message.tabId;
          void ensureSessionStateLoaded().then(async () => {
            audioActiveTabs.delete(tid);
            setTabDenoiserStatus(tid, 'idle');
            await persistSessionState();
          });
        }
        return false;
      }

      case 'OFFSCREEN_DENOISER_STATUS': {
        if (typeof message.tabId === 'number' && message.status) {
          const tid = message.tabId;
          const st = message.status as DenoiserStatus;
          void ensureSessionStateLoaded().then(() => {
            setTabDenoiserStatus(tid, st);
          });
        }
        return false;
      }

      case 'CONTENT_DENOISER_STATUS': {
        const tid = sender.tab?.id;
        if (typeof tid === 'number' && message.status) {
          const st = message.status as DenoiserStatus;
          void ensureSessionStateLoaded().then(() => {
            if (!audioActiveTabs.has(tid)) {
              setTabDenoiserStatus(tid, st);
            }
          });
        }
        return false;
      }

      case 'GET_INITIAL_SETTINGS': {
        const tabId = sender.tab?.id;
        const url = sender.tab?.url;
        if (typeof tabId !== 'number') {
          sendResponse({ settings: DEFAULT_SETTINGS, useFallbackAudio: false });
          return false;
        }
        (async () => {
          await ensureSessionStateLoaded();
          const globalCfg = await getGlobalConfig();
          const settings = await getOrInitTabSettings(tabId, url);
          sendResponse({
            settings,
            useFallbackAudio: shouldUseFallbackAudioForTab(tabId, settings, globalCfg.enabled),
          });
        })().catch(() => sendResponse({ settings: DEFAULT_SETTINGS, useFallbackAudio: false }));
        return true;
      }

      case 'GET_TAB_STATUS': {
        const { tabId, url } = message as { tabId: number; url?: string };
        (async () => {
          await ensureSessionStateLoaded();
          const globalCfg = await getGlobalConfig();
          const settings = await getOrInitTabSettings(tabId, url);
          const hostname = getHostname(url);
          const rememberedRightClick = await isHostRemembered(hostname);
          const videoCount = isSupportedUrl(url) ? await queryTabVideoCount(tabId) : 0;
          const offscreenActive = audioActiveTabs.has(tabId);
          const audioActive =
            offscreenActive ||
            (isAudioProcessingNeeded(settings) &&
              (fallbackAudioTabs.has(tabId) || globalCfg.enabled));

          sendResponse({
            settings,
            videoCount,
            audioActive,
            offscreenAudioActive: offscreenActive,
            denoiserStatus: tabDenoiserStatus.get(tabId) ?? 'idle',
            globalEnabled: globalCfg.enabled,
            hostname,
            rememberedRightClick,
            supportedPage: isSupportedUrl(url),
          });
        })();
        return true;
      }

      case 'SET_GLOBAL_MODE': {
        const { enabled, tabId, settings } = message as {
          enabled: boolean;
          tabId: number;
          settings: Partial<WebFlexSettings>;
        };
        (async () => {
          await ensureSessionStateLoaded();
          const prevCfg = await getGlobalConfig();
          const currentTabSettings = sanitizeSettings({
            ...(tabStates.get(tabId) ?? prevCfg.settings),
            ...settings,
          });
          const nextCfg = await saveGlobalConfig({
            enabled,
            settings: enabled ? currentTabSettings : prevCfg.settings,
          });

          if (enabled) {
            await syncAllTabsWithSettings(nextCfg.settings, true);
          } else {
            tabStates.set(tabId, currentTabSettings);
            await persistSessionState();
            await broadcastToTab(tabId, currentTabSettings, false);
          }

          sendResponse({
            ok: true,
            globalEnabled: nextCfg.enabled,
            settings: enabled ? nextCfg.settings : currentTabSettings,
          });
        })();
        return true;
      }

      case 'UPDATE_TAB_SETTINGS': {
        const { tabId, settings: partial } = message as {
          tabId: number;
          settings: Partial<WebFlexSettings>;
        };
        (async () => {
          await ensureSessionStateLoaded();
          const globalCfg = await getGlobalConfig();
          const base = globalCfg.enabled
            ? globalCfg.settings
            : (tabStates.get(tabId) ?? DEFAULT_SETTINGS);
          const next = sanitizeSettings({ ...base, ...partial });
          tabStates.set(tabId, next);

          const audioNeeded = isAudioProcessingNeeded(next);

          if (globalCfg.enabled) {
            await saveGlobalConfig({ enabled: true, settings: next });
            await syncAllTabsWithSettings(next, true);
          } else {
            if (audioActiveTabs.has(tabId)) {
              if (!audioNeeded) {
                await stopOffscreenAudio(tabId);
              } else {
                const res = await browser.runtime
                  .sendMessage({
                    target: 'offscreen',
                    type: 'OFFSCREEN_UPDATE_AUDIO',
                    tabId,
                    settings: next,
                  })
                  .catch(() => {
                    audioActiveTabs.delete(tabId);
                    return null;
                  });
                if (res?.denoiserStatus) {
                  setTabDenoiserStatus(tabId, res.denoiserStatus);
                }
              }
            }
            await persistSessionState();
            await broadcastToTab(tabId, next, false);
          }

          if (!next.denoiseEnabled && tabDenoiserStatus.get(tabId) !== 'unavailable') {
            setTabDenoiserStatus(tabId, 'idle');
          }

          const offscreenActive = audioActiveTabs.has(tabId);
          sendResponse({
            ok: true,
            settings: next,
            offscreenAudioActive: offscreenActive,
            denoiserStatus: tabDenoiserStatus.get(tabId) ?? 'idle',
            audioActive:
              offscreenActive ||
              (audioNeeded && (fallbackAudioTabs.has(tabId) || globalCfg.enabled)),
          });
        })();
        return true;
      }

      case 'START_TAB_AUDIO': {
        const { tabId, streamId, settings: partial } = message as {
          tabId: number;
          streamId: string;
          settings: Partial<WebFlexSettings>;
        };
        (async () => {
          await ensureSessionStateLoaded();
          const globalCfg = await getGlobalConfig();
          const base = globalCfg.enabled
            ? globalCfg.settings
            : (tabStates.get(tabId) ?? DEFAULT_SETTINGS);
          const next = sanitizeSettings({ ...base, ...partial });
          tabStates.set(tabId, next);
          if (globalCfg.enabled) {
            await saveGlobalConfig({ enabled: true, settings: next });
          }

          try {
            await ensureOffscreenDocument();
            const res = await browser.runtime.sendMessage({
              target: 'offscreen',
              type: 'OFFSCREEN_START_CAPTURE',
              tabId,
              streamId,
              settings: next,
            });
            if (res?.ok) {
              audioActiveTabs.add(tabId);
              fallbackAudioTabs.delete(tabId);
              await persistSessionState();
              if (res.denoiserStatus) {
                setTabDenoiserStatus(tabId, res.denoiserStatus);
              }
              await broadcastToTab(tabId, next, globalCfg.enabled);
              sendResponse({
                ok: true,
                audioActive: true,
                offscreenAudioActive: true,
                denoiserStatus: tabDenoiserStatus.get(tabId) ?? 'idle',
              });
            } else {
              throw new Error(res?.error || 'Failed to start offscreen capture');
            }
          } catch (err) {
            fallbackAudioTabs.add(tabId);
            await persistSessionState();
            await broadcastToTab(tabId, next, globalCfg.enabled);
            sendResponse({
              ok: false,
              fallback: true,
              offscreenAudioActive: false,
              denoiserStatus: tabDenoiserStatus.get(tabId) ?? 'idle',
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })();
        return true;
      }

      case 'ENABLE_FALLBACK_AUDIO': {
        const { tabId, settings: partial } = message as {
          tabId: number;
          settings: Partial<WebFlexSettings>;
        };
        (async () => {
          await ensureSessionStateLoaded();
          const globalCfg = await getGlobalConfig();
          const base = globalCfg.enabled
            ? globalCfg.settings
            : (tabStates.get(tabId) ?? DEFAULT_SETTINGS);
          const next = sanitizeSettings({ ...base, ...partial });
          tabStates.set(tabId, next);
          fallbackAudioTabs.add(tabId);
          await persistSessionState();
          await broadcastToTab(tabId, next, globalCfg.enabled);
          sendResponse({
            ok: true,
            fallback: true,
            denoiserStatus: tabDenoiserStatus.get(tabId) ?? 'idle',
          });
        })();
        return true;
      }

      case 'TOGGLE_REMEMBER_RIGHT_CLICK': {
        const { hostname, remember, tabId } = message as {
          hostname: string;
          remember: boolean;
          tabId: number;
        };
        (async () => {
          await ensureSessionStateLoaded();
          const globalCfg = await getGlobalConfig();
          const saved = await setHostRemembered(hostname, remember);
          if (remember) {
            const prev = tabStates.get(tabId) ?? DEFAULT_SETTINGS;
            const next = { ...prev, unlockRightClick: true };
            tabStates.set(tabId, next);
            await persistSessionState();
            await broadcastToTab(tabId, next, globalCfg.enabled);
          }
          sendResponse({ ok: true, remembered: saved });
        })();
        return true;
      }

      case 'RESET_TAB_ALL': {
        const { tabId } = message as { tabId: number };
        (async () => {
          await ensureSessionStateLoaded();
          const globalCfg = await getGlobalConfig();
          const next = { ...DEFAULT_SETTINGS };
          tabStates.set(tabId, next);

          if (globalCfg.enabled) {
            await saveGlobalConfig({ enabled: true, settings: next });
            for (const activeTid of Array.from(audioActiveTabs)) {
              await stopOffscreenAudio(activeTid);
            }
            fallbackAudioTabs.clear();
            tabDenoiserStatus.clear();
            await syncAllTabsWithSettings(next, true);
          } else {
            await stopOffscreenAudio(tabId);
            fallbackAudioTabs.delete(tabId);
            tabDenoiserStatus.set(tabId, 'idle');
            await persistSessionState();
            await broadcastToTab(tabId, next, false);
          }

          sendResponse({ ok: true, settings: next });
        })();
        return true;
      }

      default:
        return false;
    }
  });
});
