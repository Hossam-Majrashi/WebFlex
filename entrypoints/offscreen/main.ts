import { browser } from 'wxt/browser';
import { createAudioDspChain, type AudioDspChain } from '@/utils/audioDsp';
import type { DenoiserStatus, WebFlexSettings } from '@/utils/types';

interface TabAudioSession {
  stream: MediaStream;
  ctx: AudioContext;
  dsp: AudioDspChain;
}

const sessions = new Map<number, TabAudioSession>();

async function startCapture(tabId: number, streamId: string, settings: WebFlexSettings) {
  await stopCapture(tabId);

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    } as unknown as MediaTrackConstraints,
    video: false,
  });

  // Denoiser path uses 48 kHz sampleRate explicitly
  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ sampleRate: 48000 });
  } catch {
    ctx = new AudioContext();
  }
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  const source = ctx.createMediaStreamSource(stream);
  const dsp = createAudioDspChain(ctx, source, settings, (status: DenoiserStatus) => {
    browser.runtime
      .sendMessage({ type: 'OFFSCREEN_DENOISER_STATUS', tabId, status })
      .catch(() => {});
  });

  stream.getAudioTracks().forEach((track) => {
    track.addEventListener('ended', () => {
      void stopCapture(tabId);
      browser.runtime.sendMessage({ type: 'OFFSCREEN_SESSION_ENDED', tabId }).catch(() => {});
    });
  });

  sessions.set(tabId, { stream, ctx, dsp });
}

function updateCapture(
  tabId: number,
  settings: WebFlexSettings,
): { ok: boolean; denoiserStatus?: DenoiserStatus } {
  const session = sessions.get(tabId);
  if (!session) return { ok: false };
  if (session.ctx.state === 'suspended') {
    void session.ctx.resume();
  }
  session.dsp.update(settings);
  return { ok: true, denoiserStatus: session.dsp.getDenoiserStatus() };
}

async function stopCapture(tabId: number) {
  const session = sessions.get(tabId);
  if (!session) return;
  sessions.delete(tabId);
  session.dsp.destroy();
  session.stream.getTracks().forEach((t) => t.stop());
  try {
    await session.ctx.close();
  } catch {
    // Ignore close errors
  }
}

browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const msg = message as Record<string, unknown> | undefined;
  if (!msg || msg.target !== 'offscreen') return false;

  switch (msg.type) {
    case 'OFFSCREEN_PING': {
      sendResponse({ ok: true, activeTabIds: Array.from(sessions.keys()) });
      return false;
    }
    case 'OFFSCREEN_START_CAPTURE': {
      startCapture(msg.tabId as number, msg.streamId as string, msg.settings as WebFlexSettings)
        .then(() => {
          const s = sessions.get(msg.tabId as number);
          sendResponse({ ok: true, denoiserStatus: s?.dsp.getDenoiserStatus() ?? 'idle' });
        })
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      return true;
    }
    case 'OFFSCREEN_UPDATE_AUDIO': {
      const res = updateCapture(msg.tabId as number, msg.settings as WebFlexSettings);
      sendResponse(res);
      return false;
    }
    case 'OFFSCREEN_STOP_CAPTURE': {
      stopCapture(msg.tabId as number)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    default:
      return false;
  }
});
