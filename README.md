<div align="center">
  <img src="./assets/webflex-icon.svg" alt="WebFlex Logo" width="88" height="88" />
  <h1>WebFlex</h1>
  <p><strong>أداة متصفح شاملة للتحكم في الفيديو والصوت وعزل الضوضاء بالذكاء الاصطناعي</strong></p>
  <p><strong>All-in-One Browser Extension for Video Speed, 1000% Audio Boost, AI Noise Reduction & Right-Click Control</strong></p>
  <p>
    <a href="#العربية">العربية</a> • <a href="#english">English</a> • <a href="https://github.com/Hossam-Majrashi/WebFlex/releases">الإصدارات / Releases</a>
  </p>
</div>

---

<a id="العربية"></a>

## العربية

**WebFlex** هي إضافة متصفح متكاملة (Chrome MV3 وFirefox MV2) تجمع عدة أدوات احترافية للتحكم في الفيديوهات والصوتيات داخل المواقع في واجهة واحدة سريعة وثنائية اللغة (عربي / إنجليزي).

### لقطات الشاشة

<div align="center">
  <table>
    <tr>
      <th align="center">الواجهة العربية (RTL)</th>
      <th align="center">الواجهة الإنجليزية (LTR)</th>
    </tr>
    <tr>
      <td align="center"><img src="./assets/webflex-screenshot-ar.png" alt="WebFlex Arabic UI" width="320" /></td>
      <td align="center"><img src="./assets/webflex-screenshot-en.png" alt="WebFlex English UI" width="320" /></td>
    </tr>
  </table>
</div>

### المميزات الرئيسية

1. **تسريع وإبطاء الفيديو (`0.25x` – `16x`)**
   - أزرار سرعة سريعة (`0.5x`, `1x`, `1.5x`, `2x`, `3x`, `4x`, `8x`, `16x`) وشريط تحكم دقيق مع زيادة/نقصان بمقدار `0.25`.
   - الحفاظ التلقائي على نبرة الصوت الطبيعية عند التسريع.
   - يعمل عبر الإطارات المدمجة (`iframes`)، و`about:blank` / `srcdoc`، وShadow DOM (بما في ذلك المغلق)، ويحمي السرعة من إعادة الضبط التلقائي من مشغّلات المواقع.

2. **رفع الصوت حتى `1000%` + عزل الضوضاء العصبي + Clean Loudness**
   - **تضخيم الصوت (`0%` – `1000%`)**: يعمل في Chrome على مستوى التبويب بالكامل عبر `tabCapture` و`Offscreen Document` بدون قيود CORS، مع مسار بديل داخل الصفحة لـ Firefox.
   - **عزل الضوضاء بالذكاء الاصطناعي (Neural Denoiser)**: يعمل محلياً عبر `AudioWorklet` + WebAssembly / ONNX (بدون أي اتصال بخوادم خارجية أو CDN) قبل مرحلة التضخيم حتى لا يتم تكبير التشويش، مع معالجة مستقلة لقناتي الستيريو (L/R) وحارس ميزانية تلقائي (`dfn3 / dpdfnet → gtcrn → bypassed`):
     - **DeepFilterNet3 (`dfn3`)**: النموذج الافتراضي بدقة `48 kHz` (`df_bg.wasm`).
     - **DPDFNet 48k (`dpdfnet`)**: نموذج `dpdfnet2_48khz_hr.onnx` عبر Web Worker و`onnxruntime-web`.
     - **GTCRN Fast (`gtcrn`)**: نموذج خفيف وفائق السرعة (`gtcrn.wasm`).
   - **حماية الصوت وجودته (`Clean Loudness`)**:
     - مرشح تمرير عالٍ `80 Hz` لإزالة الهمهمة المنخفضة قبل المعالجة.
     - موازن صوت (`Leveler`) بضغط ديناميكي اختياري لرفع الأصوات المنخفضة بانتظام.
     - محدد قمم (`Limiter`) + تشبع ناعم (`WaveShaperNode` بمنحنى `tanh` و`oversample 4x`) يُفرضان تلقائياً عند تجاوز الصوت `100%` لمنع التقطيع (`Hard Clipping`).

3. **التحكم في البيز وحدة الصوت وإصلاح القنوات**
   - **معادل الصوت (EQ)**: يعمل بحرية كاملة حتى مع رفع الصوت إلى `1000%`:
     - **البيز (Bass)**: `110 Hz` (`-15 dB` إلى `+15 dB`).
     - **حدة الصوت (Sharpness / Treble)**: `3500 Hz` (`-15 dB` إلى `+15 dB`).
     - **تخفيف الحدة العالية (`De-Harsh`)**: `5000 Hz` (`-6 dB` إلى `0 dB`).
     - **وضوح الكلام (`Clarity`)**: `1500 Hz` (`-12 dB` إلى `+12 dB`).
     - أوضاع جاهزة: `افتراضي`، `بيز عميق`، `وضوح الكلام`، `تخفيف الحدة`، و`رفع نظيف (Clean Boost)`.
   - **إصلاح صوت السماعة الواحدة**:
     - `ستيريو عادي`، `دمج معاً (Mono)`، `اليمين للجهتين`، `اليسار للجهتين`.

4. **تفعيل النقر يمين وإظهار خيارات الفيديو**
   - فك حظر `contextmenu` و`mousedown`/`pointerdown` وتحديد النصوص في سياق الصفحة الأساسي (`MAIN world`).
   - تجاوز الطبقات الشفافة الموضوعة فوق عنصر `<video>` عند النقر بالزر الأيمن لإظهار قائمة المتصفح الأصلية (حفظ الفيديو، نسخ الرابط، صورة داخل صورة، إظهار عناصر التحكم).
   - خيار تذكر التفعيل تلقائياً لكل موقع.

5. **الحفظ العام وتبديل اللغة**
   - خيار **«حفظ وتطبيق الإعدادات على كل المواقع»** لحفظ الإعدادات ومزامنتها تلقائياً على جميع المواقع والتبويبات.
   - زر تبديل فوري بين العربية (`RTL`) والإنجليزية (`LTR`).

### التثبيت من الإصدارات (Releases)

#### Chrome / Edge / Brave
1. حمّل ملف `webflex-1.0.0-chrome.zip` من صفحة [Releases](https://github.com/Hossam-Majrashi/WebFlex/releases) وفك ضغطه في مجلد.
2. افتح `chrome://extensions/` وفعّل **Developer mode** (وضع المطوّر).
3. اضغط **Load unpacked** (تحميل إضافة غير مضغوطة) واختر المجلد المفكوك.

#### Firefox
1. حمّل ملف `webflex-1.0.0-firefox.zip` من صفحة [Releases](https://github.com/Hossam-Majrashi/WebFlex/releases).
2. افتح `about:debugging#/runtime/this-firefox`.
3. اضغط **Load Temporary Add-on** واختر ملف `.zip` (أو `manifest.json` بعد فك الضغط).

### البناء من المصدر

```bash
npm install
npx wxt prepare
npm run compile
npm run build          # مخرج Chrome MV3 في .output/chrome-mv3
npm run build:firefox  # مخرج Firefox MV2 في .output/firefox-mv2
npm run zip            # ضغط نسخة Chrome
npm run zip:firefox    # ضغط نسخة Firefox
```

### المشاريع والأدوات المساعدة (Supporting Projects & Models)

تعتمد هذه الأداة على المشاريع والنماذج مفتوحة المصدر التالية:
- **[WXT](https://github.com/wxt-dev/wxt)** (`MIT`): إطار عمل بناء إضافات المتصفح الحديثة.
- **[React](https://github.com/facebook/react)** & **[TypeScript](https://github.com/microsoft/TypeScript)** (`MIT` / `Apache-2.0`): بناء واجهة المستخدم وضمان سلامة الأنواع.
- **[DeepFilterNet](https://github.com/Rikorose/DeepFilterNet)** عبر **[@lofcz/deepfilternet-web](https://github.com/lofcz/DeepFilterNet)** (`MIT OR Apache-2.0` للشيفرة والأوزان): نموذج DeepFilterNet3 لعزل الضوضاء بدقة `48 kHz` عبر WASM SIMD.
- **[GTCRN](https://github.com/Xiaobin-Rong/gtcrn)** عبر **[@sapphi-red/gtcrn-wasm](https://github.com/sapphi-red/gtcrn-wasm)** (`MIT`) و**[pffft](https://bitbucket.org/jpommier/pffft)** (`FFTPACK / UCAR`): نموذج GTCRN فائق الخفة لعزل الضوضاء بالزمن الحقيقي.
- **[DPDFNet](https://github.com/ceva-ip/DPDFNet)** ([Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet)، ترخيص `Apache-2.0` للشيفرة والأوزان): نموذج `dpdfnet2_48khz_hr.onnx` ثنائي المسار لعزل الضوضاء بدقة `48 kHz`.
- **[ONNX Runtime Web](https://github.com/microsoft/onnxruntime)** (`MIT`): محرك تشغيل نماذج ONNX محلياً داخل المتصفح عبر WASM.
- **[web-ext](https://github.com/mozilla/web-ext)** (`MPL-2.0`): أداة فحص وتغليف إضافات Firefox.

### المطوّر
- **الاسم**: حسام حسن مجرشي
- **البريد الإلكتروني**: [Hossam.Majrashi@gmail.com](mailto:Hossam.Majrashi@gmail.com)
- **الموقع والأعمال**: [hossam-majrashi.github.io/Works](https://hossam-majrashi.github.io/Works/)

---

<a id="english"></a>

## English

**WebFlex** is an all-in-one browser extension (Chrome MV3 & Firefox MV2) combining video speed control, 1000% volume amplification, local AI neural noise reduction, clean-loudness dynamics, tone EQ, stereo channel fixing, and right-click unblocking in a single bilingual (Arabic / English) interface.

### Screenshots

<div align="center">
  <table>
    <tr>
      <th align="center">Arabic UI (RTL)</th>
      <th align="center">English UI (LTR)</th>
    </tr>
    <tr>
      <td align="center"><img src="./assets/webflex-screenshot-ar.png" alt="WebFlex Arabic UI" width="320" /></td>
      <td align="center"><img src="./assets/webflex-screenshot-en.png" alt="WebFlex English UI" width="320" /></td>
    </tr>
  </table>
</div>

### Key Features

1. **Video Speed Control (`0.25x` – `16x`)**
   - Quick presets (`0.5x` to `16x`), fine slider, and `-0.25` / `+0.25` step controls.
   - Automatic natural pitch preservation (`preservesPitch` enabled by default).
   - Works across standard `<video>` elements, nested `iframes`, `about:blank` / `srcdoc` frames, and open/closed Shadow DOM, preventing custom players from resetting `playbackRate`.

2. **Volume Boost up to `1000%` + Neural Noise Reduction + Clean Loudness**
   - **Volume Booster (`0%` – `1000%`)**: Uses `tabCapture` + Offscreen Document in Chrome MV3 (works across all sites and iframes regardless of CORS), with an in-page fallback path for Firefox.
   - **Local Neural Denoiser (`AudioWorklet`)**: Runs 100% locally via bundled WASM/ONNX binaries (no CDN, no remote downloads) *before* master gain so background noise is never amplified. Processes Left & Right channels with independent model states and an automatic CPU budget guard (`dfn3 / dpdfnet → gtcrn → bypassed`):
     - **DeepFilterNet3 (`dfn3`)**: Default `48 kHz` WASM SIMD backend (`df_bg.wasm`).
     - **DPDFNet 48k (`dpdfnet`)**: `dpdfnet2_48khz_hr.onnx` executed in a dedicated Web Worker via `onnxruntime-web`.
     - **GTCRN Fast (`gtcrn`)**: Ultra-lightweight `gtcrn.wasm` backend with internal 48 kHz ↔ 16 kHz resampling.
   - **Clean Loudness Chain**:
     - `80 Hz` high-pass filter before the denoiser to strip low-end rumble.
     - Optional `Leveler` (`DynamicsCompressorNode`: `-24 dB`, knee `12`, ratio `4`, `5ms/250ms`).
     - `Limiter` (`-2 dB`, knee `6`, ratio `16`, `2ms/150ms`) + `Soft-Clip` (`WaveShaperNode`, `tanh` curve, `oversample: '4x'`) automatically forced ON whenever `volume > 100%` to prevent hard clipping and crackle.

3. **Bass, Clarity, Sharpness EQ & One-Sided Audio Fixer**
   - Independent EQ controls that stay fully active even at `1000%` volume:
     - **Bass**: `110 Hz` low-shelf (`-15` to `+15 dB`).
     - **Sharpness / Treble**: `3500 Hz` high-shelf (`-15` to `+15 dB`).
     - **De-Harsh**: `5000 Hz` high-shelf cut (`-6` to `0 dB`).
     - **Voice Clarity**: `1500 Hz` peaking (`-12` to `+12 dB`).
     - Presets: `Flat`, `Deep Bass`, `Voice`, `Soft Boost`, and `Clean Boost`.
   - **Channel Matrix (`2x2`)**: `Stereo`, `Combine (Mono)`, `Right → Both`, and `Left → Both` to fix one-sided audio videos.

4. **Right-Click & Video Context Menu Unlocker**
   - Runs in `MAIN` world from `document_start` to unblock `contextmenu`, right-button pointer events, and text selection.
   - Bypasses transparent overlay layers on `<video>` elements during right-click so the native browser video menu (Save video, Copy video address, Picture-in-Picture, Show controls) appears.
   - Optional per-domain auto-enable persistence.

5. **Global Persistence & Bilingual UI**
   - **Save & Apply on All Sites** toggle persists settings across tabs and browser restarts.
   - Instant `AR` (`RTL`) / `EN` (`LTR`) language switcher in the header.

### Installation from Releases

#### Chrome / Edge / Brave
1. Download `webflex-1.0.0-chrome.zip` from [Releases](https://github.com/Hossam-Majrashi/WebFlex/releases) and extract it.
2. Open `chrome://extensions/` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.

#### Firefox
1. Download `webflex-1.0.0-firefox.zip` from [Releases](https://github.com/Hossam-Majrashi/WebFlex/releases).
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on** and select the `.zip` package (or extracted `manifest.json`).

### Build from Source

```bash
npm install
npx wxt prepare
npm run compile
npm run build          # Chrome MV3 output in .output/chrome-mv3
npm run build:firefox  # Firefox MV2 output in .output/firefox-mv2
npm run zip            # Chrome release zip
npm run zip:firefox    # Firefox release & source zips
```

### Supporting Projects & Models

WebFlex builds upon the following open-source projects and pre-trained models:
- **[WXT](https://github.com/wxt-dev/wxt)** (`MIT`) — Next-gen web extension framework.
- **[React](https://github.com/facebook/react)** & **[TypeScript](https://github.com/microsoft/TypeScript)** (`MIT` / `Apache-2.0`) — Popup UI and strict type safety.
- **[DeepFilterNet](https://github.com/Rikorose/DeepFilterNet)** via **[@lofcz/deepfilternet-web](https://github.com/lofcz/DeepFilterNet)** (`MIT OR Apache-2.0`, code & weights) — 48 kHz DeepFilterNet3 WASM SIMD speech enhancement.
- **[GTCRN](https://github.com/Xiaobin-Rong/gtcrn)** via **[@sapphi-red/gtcrn-wasm](https://github.com/sapphi-red/gtcrn-wasm)** (`MIT`, code & weights) & **[pffft](https://bitbucket.org/jpommier/pffft)** (`FFTPACK / UCAR`) — Ultra-fast streaming speech enhancement in WASM SIMD.
- **[DPDFNet](https://github.com/ceva-ip/DPDFNet)** ([Ceva-IP/DPDFNet](https://huggingface.co/Ceva-IP/DPDFNet), `Apache-2.0`, code & weights) — 48 kHz causal dual-path `dpdfnet2_48khz_hr.onnx` model.
- **[ONNX Runtime Web](https://github.com/microsoft/onnxruntime)** (`MIT`) — Local browser WASM ONNX inference runtime.
- **[web-ext](https://github.com/mozilla/web-ext)** (`MPL-2.0`) — Firefox extension linting and validation.

### Developer
- **Name**: Hossam Hassan Majrashi (حسام حسن مجرشي)
- **Email**: [Hossam.Majrashi@gmail.com](mailto:Hossam.Majrashi@gmail.com)
- **Website**: [hossam-majrashi.github.io/Works](https://hossam-majrashi.github.io/Works/)
