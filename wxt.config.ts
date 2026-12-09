import { defineConfig } from 'wxt';

/**
 * Strips/hardens unsafe linter-flagged sinks in third-party dependencies so
 * WebFlex passes strict CSP & AMO validation with zero warnings:
 * 1) react-dom-client: replaces unused `dangerouslySetInnerHTML` assignments
 *    with an explicit error (WebFlex never uses `dangerouslySetInnerHTML`).
 * 2) onnxruntime-web: replaces dynamic `import(url)` with a fixed static literal
 *    import to the single locally bundled `/denoise/ort-wasm-simd-threaded.mjs`
 *    module (combined with pre-fetched `ort.env.wasm.wasmBinary`).
 */
function webflexSanitizeDepsPlugin() {
  return {
    name: 'webflex-sanitize-deps',
    transform(code: string, id: string) {
      if (id.includes('react-dom-client')) {
        const next = code.replaceAll(
          '(domElement.innerHTML = key)',
          '(() => { throw Error("dangerouslySetInnerHTML is disabled"); })()',
        );
        if (next !== code) return { code: next, map: null };
      }
      if (id.includes('onnxruntime-web') && id.includes('ort.wasm')) {
        const next = code.replace(
          /\(await import\(\/\*webpackIgnore:true\*\/\s*\/\*@vite-ignore\*\/([a-zA-Z_$][\w$]*)\)\)\.default/g,
          '(await import(/* @vite-ignore */ "/denoise/ort-wasm-simd-threaded.mjs")).default',
        );
        if (next !== code) return { code: next, map: null };
      }
      return null;
    },
  };
}

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [webflexSanitizeDepsPlugin()],
    resolve: {
      conditions: ['onnxruntime-web-use-extern-wasm'],
    },
  }),
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';

    return {
      name: 'WebFlex - أداة الفيديو والصوت الشاملة',
      version: '1.0.1',
      description:
        'تسريع الفيديو، رفع الصوت حتى 1000%، عزل الضوضاء بالذكاء الاصطناعي، التحكم في البيز وحدة الصوت، توحيد قنوات الصوت، وتفعيل النقر يمين على المواقع والفيديو.',
      homepage_url: 'https://hossam-majrashi.github.io/Works/',
      author: isFirefox
        ? 'حسام حسن مجرشي <Hossam.Majrashi@gmail.com>'
        : { email: 'Hossam.Majrashi@gmail.com' },
      ...(isFirefox
        ? {
            developer: {
              name: 'حسام حسن مجرشي',
              url: 'https://hossam-majrashi.github.io/Works/',
            },
            browser_specific_settings: {
              gecko: {
                id: 'webflex@hossam-majrashi.github.io',
                data_collection_permissions: {
                  required: ['none'],
                },
              },
            },
            permissions: ['storage', 'tabs', 'activeTab', 'scripting', '<all_urls>'],
            web_accessible_resources: ['denoise-worklet.js', 'dpdfnet-worker.js', 'denoise/*'],
          }
        : {
            content_security_policy: {
              extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
            },
            permissions: ['storage', 'tabs', 'activeTab', 'tabCapture', 'offscreen', 'scripting'],
            web_accessible_resources: [
              {
                resources: ['denoise-worklet.js', 'dpdfnet-worker.js', 'denoise/*'],
                matches: ['<all_urls>'],
              },
            ],
          }),
    };
  },
});
