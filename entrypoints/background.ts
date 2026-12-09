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

const tabStates = new Map<number, WebFlexSettings>();
const audioActiveTabs = new Set<number>();
const fallbackAudioTabs = new Set<number>();
const tabDenoiserStatus = new Map<number, DenoiserStatus>();

let creatingOffscreen: Promise<void> | null = null;
let globalConfigCache: GlobalConfig | null = null;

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
  const globalCfg = await getGlobalConfig();
  if (globalCfg.enabled) {
    tabStates.set(tabId, globalCfg.settings);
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
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  })();

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function stopOffscreenAudio(tabId: number): Promise<void> {
  if (!audioActiveTabs.has(tabId)) return;
  audioActiveTabs.delete(tabId);
  tabDenoiserStatus.set(tabId, 'idle');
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

  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && GLOBAL_CONFIG_KEY in changes) {
      globalConfigCache = null;
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    tabStates.delete(tabId);
    fallbackAudioTabs.delete(tabId);
    tabDenoiserStatus.delete(tabId);
    void stopOffscreenAudio(tabId);
  });

  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    void (async () => {
      const globalCfg = await getGlobalConfig();
      if (globalCfg.enabled) {
        tabStates.set(tabId, globalCfg.settings);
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
          audioActiveTabs.delete(message.tabId);
          setTabDenoiserStatus(message.tabId, 'idle');
        }
        return false;
      }

      case 'OFFSCREEN_DENOISER_STATUS': {
        if (typeof message.tabId === 'number' && message.status) {
          setTabDenoiserStatus(message.tabId, message.status as DenoiserStatus);
        }
        return false;
      }

      case 'CONTENT_DENOISER_STATUS': {
        const tid = sender.tab?.id;
        if (typeof tid === 'number' && message.status && !audioActiveTabs.has(tid)) {
          setTabDenoiserStatus(tid, message.status as DenoiserStatus);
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
          const globalCfg = await getGlobalConfig();
          const base = globalCfg.enabled
            ? globalCfg.settings
            : (tabStates.get(tabId) ?? DEFAULT_SETTINGS);
          const next = sanitizeSettings({ ...base, ...partial });
          tabStates.set(tabId, next);
          fallbackAudioTabs.add(tabId);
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
          const globalCfg = await getGlobalConfig();
          const saved = await setHostRemembered(hostname, remember);
          if (remember) {
            const prev = tabStates.get(tabId) ?? DEFAULT_SETTINGS;
            const next = { ...prev, unlockRightClick: true };
            tabStates.set(tabId, next);
            await broadcastToTab(tabId, next, globalCfg.enabled);
          }
          sendResponse({ ok: true, remembered: saved });
        })();
        return true;
      }

      case 'RESET_TAB_ALL': {
        const { tabId } = message as { tabId: number };
        (async () => {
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
