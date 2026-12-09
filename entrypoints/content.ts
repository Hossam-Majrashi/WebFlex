import { applyContentAudioFallback } from '@/utils/contentAudioFallback';
import {
  DEFAULT_SETTINGS,
  REMEMBERED_HOSTS_KEY,
  sanitizeSettings,
  type WebFlexSettings,
} from '@/utils/types';

const UNBLOCK_EVENT = '__webflex_unblock_state__';
const SPEED_EVENT = '__webflex_speed_state__';

interface ContentGlobal {
  __webflexContentLoaded?: boolean;
}

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  matchAboutBlank: true,
  matchOriginAsFallback: true,
  runAt: 'document_start',
  main() {
    const g = globalThis as ContentGlobal;
    if (g.__webflexContentLoaded) return;
    g.__webflexContentLoaded = true;

    let currentSettings: WebFlexSettings = { ...DEFAULT_SETTINGS };
    let useFallbackAudio = false;
    let reapplyingSpeed = false;

    const trackedMedia = new WeakSet<HTMLMediaElement>();

    const collectMediaElements = (root: ParentNode = document): HTMLMediaElement[] => {
      const results: HTMLMediaElement[] = [];
      const walk = (node: ParentNode) => {
        const media = node.querySelectorAll('video, audio');
        media.forEach((el) => {
          if (el instanceof HTMLMediaElement) {
            results.push(el);
          }
        });
        const all = node.querySelectorAll('*');
        all.forEach((el) => {
          if (el.shadowRoot) {
            walk(el.shadowRoot);
          }
        });
      };
      walk(root);
      return results;
    };

    const applySpeedToElement = (el: HTMLMediaElement, force = false) => {
      const targetSpeed = currentSettings.speed;
      const preservePitch = currentSettings.preservePitch;

      if (!force && targetSpeed === 1 && preservePitch === true) {
        return;
      }

      reapplyingSpeed = true;
      try {
        if (Math.abs(el.defaultPlaybackRate - targetSpeed) > 0.001) {
          el.defaultPlaybackRate = targetSpeed;
        }
        if (Math.abs(el.playbackRate - targetSpeed) > 0.001) {
          el.playbackRate = targetSpeed;
        }
        if ('preservesPitch' in el && el.preservesPitch !== preservePitch) {
          el.preservesPitch = preservePitch;
        }
        const legacyEl = el as HTMLMediaElement & {
          mozPreservesPitch?: boolean;
          webkitPreservesPitch?: boolean;
        };
        if ('mozPreservesPitch' in legacyEl) {
          legacyEl.mozPreservesPitch = preservePitch;
        }
        if ('webkitPreservesPitch' in legacyEl) {
          legacyEl.webkitPreservesPitch = preservePitch;
        }
      } finally {
        reapplyingSpeed = false;
      }
    };

    const trackMediaElement = (el: HTMLMediaElement) => {
      if (trackedMedia.has(el)) return;
      trackedMedia.add(el);

      const enforce = () => {
        if (reapplyingSpeed) return;
        if (currentSettings.speed !== 1 || !currentSettings.preservePitch) {
          applySpeedToElement(el, true);
        }
      };

      el.addEventListener('ratechange', enforce);
      el.addEventListener('loadedmetadata', enforce);
      el.addEventListener('loadeddata', enforce);
      el.addEventListener('canplay', enforce);
      el.addEventListener('play', enforce);
      el.addEventListener('playing', enforce);
    };

    const syncMainWorldBridges = () => {
      if (document.documentElement) {
        document.documentElement.dataset.webflexUnblock = currentSettings.unlockRightClick
          ? '1'
          : '0';
        document.documentElement.dataset.webflexSpeed = String(currentSettings.speed);
        document.documentElement.dataset.webflexPitch = currentSettings.preservePitch ? '1' : '0';
      }
      document.dispatchEvent(
        new CustomEvent(UNBLOCK_EVENT, {
          detail: { enabled: currentSettings.unlockRightClick },
        }),
      );
      document.dispatchEvent(
        new CustomEvent(SPEED_EVENT, {
          detail: {
            speed: currentSettings.speed,
            preservePitch: currentSettings.preservePitch,
          },
        }),
      );
    };

    const applyAll = (forceSpeed = false) => {
      syncMainWorldBridges();

      const mediaElements = collectMediaElements();
      for (const el of mediaElements) {
        trackMediaElement(el);
        applySpeedToElement(el, forceSpeed);
      }

      applyContentAudioFallback(mediaElements, currentSettings, useFallbackAudio, (status) => {
        void browser.runtime
          .sendMessage({ type: 'CONTENT_DENOISER_STATUS', status })
          .catch(() => {});
      });
    };

    const updateSettings = (next: Partial<WebFlexSettings>, fallbackAudio?: boolean) => {
      const prevSpeed = currentSettings.speed;
      const prevPitch = currentSettings.preservePitch;
      currentSettings = sanitizeSettings({ ...currentSettings, ...next });
      if (typeof fallbackAudio === 'boolean') {
        useFallbackAudio = fallbackAudio;
      }
      const speedChanged =
        prevSpeed !== currentSettings.speed || prevPitch !== currentSettings.preservePitch;
      applyAll(speedChanged);
    };

    // Capture media events at window level in case media appears before MutationObserver
    for (const evt of ['play', 'playing', 'loadedmetadata', 'canplay']) {
      window.addEventListener(
        evt,
        (e) => {
          if (e.target instanceof HTMLMediaElement) {
            trackMediaElement(e.target);
            if (currentSettings.speed !== 1 || !currentSettings.preservePitch) {
              applySpeedToElement(e.target, true);
            }
          }
        },
        { capture: true },
      );
    }

    // Fast path for remembered hosts at document_start before async roundtrip
    const hostname = window.location.hostname;
    if (hostname) {
      void browser.storage.local
        .get(REMEMBERED_HOSTS_KEY)
        .then((res) => {
          const hosts = res[REMEMBERED_HOSTS_KEY];
          if (Array.isArray(hosts) && hosts.includes(hostname)) {
            updateSettings({ unlockRightClick: true });
          }
        })
        .catch(() => {});
    }

    // Fetch authoritative tab settings from background
    void browser.runtime
      .sendMessage({ type: 'GET_INITIAL_SETTINGS' })
      .then((res) => {
        if (res?.settings) {
          updateSettings(res.settings, Boolean(res.useFallbackAudio));
        }
      })
      .catch(() => {});

    // Watch for dynamically added videos (SPAs, Shorts, playlists)
    let observerTimer: number | null = null;
    const observer = new MutationObserver(() => {
      if (observerTimer !== null) return;
      observerTimer = window.setTimeout(() => {
        observerTimer = null;
        applyAll(false);
      }, 150);
    });

    const startObserver = () => {
      const target = document.documentElement || document;
      observer.observe(target, { childList: true, subtree: true });
      applyAll(false);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    } else {
      startObserver();
    }

    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message) return false;

      if (message.type === 'APPLY_PAGE_SETTINGS') {
        updateSettings(message.settings, message.useFallbackAudio);
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === 'GET_PAGE_INFO') {
        const media = collectMediaElements();
        const videoCount = media.filter((el) => el.tagName === 'VIDEO').length;
        sendResponse({ videoCount });
        return false;
      }

      return false;
    });
  },
});
