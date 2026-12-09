import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    resolve: {
      conditions: ['onnxruntime-web-use-extern-wasm'],
    },
  }),
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';

    return {
      name: 'WebFlex - أداة الفيديو والصوت الشاملة',
      version: '1.0.0',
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
