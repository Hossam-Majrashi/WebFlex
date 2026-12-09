const UNBLOCK_EVENT = '__webflex_unblock_state__';
const SPEED_EVENT = '__webflex_speed_state__';
const STYLE_ID = 'webflex-unblock-style';

interface SavedStyle {
  el: HTMLElement;
  value: string;
  priority: string;
}

interface MainWindow extends Window {
  __webflexMainLoaded?: boolean;
}

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  matchAboutBlank: true,
  matchOriginAsFallback: true,
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const win = window as MainWindow;
    if (win.__webflexMainLoaded) return;
    win.__webflexMainLoaded = true;

    // -------------------------------------------------------------------------
    // Part A: Right-Click & Video Options Unlocker
    // -------------------------------------------------------------------------
    let enabled = document.documentElement?.dataset.webflexUnblock === '1';
    let restoreTimer: number | null = null;
    let activeOverrides: SavedStyle[] = [];

    const syncStyle = () => {
      const existing = document.getElementById(STYLE_ID);
      if (enabled) {
        if (!existing) {
          const style = document.createElement('style');
          style.id = STYLE_ID;
          style.textContent = `
            *, *::before, *::after {
              -webkit-user-select: text !important;
              user-select: text !important;
            }
            video {
              pointer-events: auto !important;
            }
          `;
          (document.head || document.documentElement)?.appendChild(style);
        }
      } else if (existing) {
        existing.remove();
      }
    };

    const restorePointerEvents = () => {
      if (restoreTimer !== null) {
        window.clearTimeout(restoreTimer);
        restoreTimer = null;
      }
      for (const item of activeOverrides) {
        if (item.value) {
          item.el.style.setProperty('pointer-events', item.value, item.priority);
        } else {
          item.el.style.removeProperty('pointer-events');
        }
      }
      activeOverrides = [];
    };

    const temporarilyRevealVideoUnderCursor = (clientX: number, clientY: number) => {
      restorePointerEvents();

      const stack = document.elementsFromPoint(clientX, clientY);
      const videoIndex = stack.findIndex((el) => el.tagName === 'VIDEO');
      if (videoIndex <= 0) return;

      const overrides: SavedStyle[] = [];
      for (let i = 0; i < videoIndex; i++) {
        const el = stack[i];
        if (!(el instanceof HTMLElement)) continue;
        if (el === document.documentElement || el === document.body) continue;

        overrides.push({
          el,
          value: el.style.getPropertyValue('pointer-events'),
          priority: el.style.getPropertyPriority('pointer-events'),
        });
        el.style.setProperty('pointer-events', 'none', 'important');
      }

      const videoEl = stack[videoIndex];
      if (videoEl instanceof HTMLElement) {
        const computed = window.getComputedStyle(videoEl).pointerEvents;
        if (computed === 'none') {
          overrides.push({
            el: videoEl,
            value: videoEl.style.getPropertyValue('pointer-events'),
            priority: videoEl.style.getPropertyPriority('pointer-events'),
          });
          videoEl.style.setProperty('pointer-events', 'auto', 'important');
        }
      }

      activeOverrides = overrides;
      restoreTimer = window.setTimeout(restorePointerEvents, 450);
    };

    const clearInlineBlockers = (target: EventTarget | null) => {
      if (document.oncontextmenu) document.oncontextmenu = null;
      if (document.onselectstart) document.onselectstart = null;
      if (document.body) {
        if (document.body.oncontextmenu) document.body.oncontextmenu = null;
        if (document.body.onselectstart) document.body.onselectstart = null;
      }
      if (target instanceof HTMLElement) {
        if (target.oncontextmenu) target.oncontextmenu = null;
        if (target.onmousedown) target.onmousedown = null;
        if (target.onselectstart) target.onselectstart = null;
        if (target.hasAttribute('oncontextmenu')) {
          target.removeAttribute('oncontextmenu');
        }
      }
    };

    const setUnblockEnabled = (next: boolean) => {
      enabled = Boolean(next);
      if (document.documentElement) {
        document.documentElement.dataset.webflexUnblock = enabled ? '1' : '0';
      }
      if (!enabled) {
        restorePointerEvents();
      }
      syncStyle();
    };

    document.addEventListener(UNBLOCK_EVENT, (ev) => {
      const custom = ev as CustomEvent<{ enabled?: boolean }>;
      setUnblockEnabled(Boolean(custom.detail?.enabled));
    });

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', syncStyle, { once: true });
    } else {
      syncStyle();
    }

    const handleContextMenu = (e: Event) => {
      if (!enabled) return;
      clearInlineBlockers(e.target);
      e.stopImmediatePropagation();
      if (activeOverrides.length > 0) {
        window.setTimeout(restorePointerEvents, 120);
      }
    };

    const handleRightButtonPointer = (e: MouseEvent | PointerEvent) => {
      if (!enabled) return;
      if (e.button !== 2 && (e.buttons & 2) === 0) return;

      clearInlineBlockers(e.target);
      if (e.type === 'pointerdown' || e.type === 'mousedown') {
        temporarilyRevealVideoUnderCursor(e.clientX, e.clientY);
      }
      e.stopImmediatePropagation();
    };

    const handleMiscBlockedEvent = (e: Event) => {
      if (!enabled) return;
      e.stopImmediatePropagation();
    };

    window.addEventListener('contextmenu', handleContextMenu, { capture: true });
    window.addEventListener('pointerdown', handleRightButtonPointer, { capture: true });
    window.addEventListener('mousedown', handleRightButtonPointer, { capture: true });
    window.addEventListener('pointerup', handleRightButtonPointer, { capture: true });
    window.addEventListener('mouseup', handleRightButtonPointer, { capture: true });
    window.addEventListener('selectstart', handleMiscBlockedEvent, { capture: true });
    window.addEventListener('copy', handleMiscBlockedEvent, { capture: true });
    window.addEventListener('cut', handleMiscBlockedEvent, { capture: true });
    window.addEventListener('dragstart', handleMiscBlockedEvent, { capture: true });

    // -------------------------------------------------------------------------
    // Part B: MAIN-World Video Speed Enforcer (closed shadow DOM & custom players)
    // -------------------------------------------------------------------------
    const rawDatasetSpeed = Number(document.documentElement?.dataset.webflexSpeed);
    let targetSpeed = Number.isFinite(rawDatasetSpeed) && rawDatasetSpeed > 0 ? rawDatasetSpeed : 1;
    let preservePitch = document.documentElement?.dataset.webflexPitch !== '0';
    let speedModifiedByUser = targetSpeed !== 1 || !preservePitch;
    let isApplying = false;
    let enforceTimer: number | null = null;

    const shadowRoots = new Set<WeakRef<ShadowRoot>>();
    const trackedMedia = new Set<WeakRef<HTMLMediaElement>>();
    const trackedSet = new WeakSet<HTMLMediaElement>();

    const registerMedia = (el: HTMLMediaElement) => {
      if (!trackedSet.has(el)) {
        trackedSet.add(el);
        trackedMedia.add(new WeakRef(el));
      }
    };

    const applySpeedToEl = (el: HTMLMediaElement, force = false) => {
      registerMedia(el);
      if (!force && !speedModifiedByUser && targetSpeed === 1 && preservePitch) {
        return;
      }

      isApplying = true;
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
        const legacy = el as HTMLMediaElement & {
          mozPreservesPitch?: boolean;
          webkitPreservesPitch?: boolean;
        };
        if ('mozPreservesPitch' in legacy) legacy.mozPreservesPitch = preservePitch;
        if ('webkitPreservesPitch' in legacy) legacy.webkitPreservesPitch = preservePitch;
      } catch {
        // Ignore if element rejects rate
      } finally {
        isApplying = false;
      }
    };

    const collectAndApplyAll = (force = false) => {
      const applyInRoot = (root: ParentNode) => {
        root.querySelectorAll('video, audio').forEach((node) => {
          if (node instanceof HTMLMediaElement) {
            applySpeedToEl(node, force);
          }
        });
        root.querySelectorAll('*').forEach((node) => {
          if (node.shadowRoot) {
            applyInRoot(node.shadowRoot);
          }
        });
      };

      applyInRoot(document);

      for (const ref of shadowRoots) {
        const sr = ref.deref();
        if (!sr) {
          shadowRoots.delete(ref);
          continue;
        }
        applyInRoot(sr);
      }

      for (const ref of trackedMedia) {
        const media = ref.deref();
        if (!media) {
          trackedMedia.delete(ref);
          continue;
        }
        applySpeedToEl(media, force);
      }
    };

    const syncEnforceInterval = () => {
      const needsHeartbeat = targetSpeed !== 1 || !preservePitch;
      if (needsHeartbeat && enforceTimer === null) {
        enforceTimer = window.setInterval(() => {
          collectAndApplyAll(false);
        }, 400);
      } else if (!needsHeartbeat && enforceTimer !== null) {
        window.clearInterval(enforceTimer);
        enforceTimer = null;
      }
    };

    // Intercept closed and open shadow roots from document_start
    const origAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init: ShadowRootInit) {
      const root = origAttachShadow.call(this, init);
      shadowRoots.add(new WeakRef(root));
      return root;
    };

    // Intercept HTMLMediaElement.play() so dynamically created / detached media is captured
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      registerMedia(this);
      if (speedModifiedByUser || targetSpeed !== 1 || !preservePitch) {
        applySpeedToEl(this, true);
      }
      return origPlay.apply(this, args);
    };

    const handleMediaEvent = (e: Event) => {
      const target = e.target;
      if (!(target instanceof HTMLMediaElement)) return;
      registerMedia(target);
      if (isApplying) return;
      if (speedModifiedByUser && (targetSpeed !== 1 || !preservePitch)) {
        applySpeedToEl(target, true);
      }
    };

    const mediaEvents = [
      'play',
      'playing',
      'canplay',
      'loadedmetadata',
      'loadeddata',
      'durationchange',
      'ratechange',
    ];
    for (const evt of mediaEvents) {
      window.addEventListener(evt, handleMediaEvent, { capture: true });
    }

    document.addEventListener(SPEED_EVENT, (ev) => {
      const detail = (ev as CustomEvent<{ speed?: number; preservePitch?: boolean }>).detail;
      if (!detail) return;
      const nextSpeed = Number(detail.speed);
      const nextPitch = detail.preservePitch ?? true;
      if (!Number.isFinite(nextSpeed) || nextSpeed <= 0) return;

      const changed = nextSpeed !== targetSpeed || nextPitch !== preservePitch;
      targetSpeed = nextSpeed;
      preservePitch = nextPitch;
      speedModifiedByUser = targetSpeed !== 1 || !preservePitch;

      if (changed) {
        collectAndApplyAll(true);
      }
      syncEnforceInterval();
    });

    syncEnforceInterval();
  },
});
