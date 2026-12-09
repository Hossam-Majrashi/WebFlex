export type UiLanguage = 'ar' | 'en';

export const UI_LANG_STORAGE_KEY = 'webflex_ui_lang';

export interface UiStrings {
  subtitleFallback: string;
  resetAll: string;
  langSwitchTitle: string;
  langBadge: string;
  globalTitle: string;
  globalDescOn: string;
  globalDescOff: string;
  restrictedNotice: string;
  connectionError: string;
  speedTitle: string;
  videosCount: (count: number) => string;
  includesFrames: string;
  audioTitle: string;
  activeBadge: string;
  resetAudio: string;
  volumeLabel: string;
  denoiseHeader: string;
  denoiseToggleLabel: string;
  denoiseStrengthLabel: string;
  denoiseModelLabel: string;
  denoiseStatusPrefix: string;
  denoiseUnavailableNote: string;
  denoiseStatus: {
    idle: string;
    dfn3: string;
    dpdfnet: string;
    gtcrn: string;
    bypassed: string;
    unavailable: string;
  };
  channelFixHeader: string;
  eqHeader: string;
  bassLabel: string;
  sharpnessLabel: string;
  sharpnessMin: string;
  sharpnessMax: string;
  deHarshLabel: string;
  clarityLabel: string;
  levelerLabel: string;
  limiterLabel: string;
  limiterForcedLabel: string;
  rightClickTitle: string;
  rightClickEnabled: string;
  rightClickSubTitle: string;
  rightClickDesc: string;
  rememberHost: (host: string) => string;
  developerLabel: string;
  websiteLabel: string;
  presets: {
    flat: string;
    deep_bass: string;
    voice_clarity: string;
    soft_boost: string;
    clean_boost: string;
  };
  channels: {
    stereo: string;
    mono: string;
    copy_right: string;
    copy_left: string;
  };
  denoiseModels: {
    dfn3: string;
    dpdfnet: string;
    gtcrn: string;
  };
}

export const TRANSLATIONS: Record<UiLanguage, UiStrings> = {
  ar: {
    subtitleFallback: 'أداة التحكم الشاملة',
    resetAll: 'إعادة ضبط الكل',
    langSwitchTitle: 'Switch to English',
    langBadge: 'EN',
    globalTitle: 'حفظ وتطبيق الإعدادات على كل المواقع',
    globalDescOn: 'مفعل: يتم حفظ وتطبيق الإعدادات تلقائياً على جميع المواقع والتبويبات',
    globalDescOff: 'مؤقت للتبويب الحالي فقط — فعّله للحفظ على كل المواقع',
    restrictedNotice:
      'صفحات المتصفح الداخلية لا تسمح بتعديل الفيديو أو الصوت. افتح موقعاً عادياً لاستخدام الأدوات.',
    connectionError: 'تعذر الاتصال بخدمة الإضافة.',
    speedTitle: 'تسريع الفيديو',
    videosCount: (count) => `${count} فيديو`,
    includesFrames: 'يشمل الإطارات',
    audioTitle: 'رفع الصوت 1000% وعزل الضوضاء والمعادل',
    activeBadge: 'نشط',
    resetAudio: 'تصفير الصوت',
    volumeLabel: 'رفع مستوى الصوت (حتى 1000%)',
    denoiseHeader: 'عزل الضوضاء بالذكاء الاصطناعي (قبل التضخيم)',
    denoiseToggleLabel: 'عزل الضوضاء العصبي (Noise Reduction)',
    denoiseStrengthLabel: 'قوة العزل',
    denoiseModelLabel: 'نموذج العزل',
    denoiseStatusPrefix: 'المحرك النشط:',
    denoiseUnavailableNote: 'عزل الضوضاء العصبي غير متاح في هذه الصفحة أو المتصفح',
    denoiseStatus: {
      idle: 'متوقف',
      dfn3: 'DeepFilterNet3 (dfn3)',
      dpdfnet: 'DPDFNet 48k (dpdfnet)',
      gtcrn: 'GTCRN Fast (gtcrn)',
      bypassed: 'تم التجاوز تلقائياً (bypassed)',
      unavailable: 'غير متاح (unavailable)',
    },
    channelFixHeader: 'إصلاح صوت السماعة الواحدة (تشغيل اليمين واليسار معاً)',
    eqHeader: 'معادل الصوت ونقاء الصوت (يعمل بحرية حتى مع 1000%)',
    bassLabel: 'البيز (Bass)',
    sharpnessLabel: 'حدة الصوت (Sharpness / Treble)',
    sharpnessMin: 'ناعم وأقل حدة (-15)',
    sharpnessMax: 'حاد وأوضح (+15)',
    deHarshLabel: 'تخفيف الحدة العالية 5 kHz (De-Harsh)',
    clarityLabel: 'وضوح الكلام (Mid / Clarity)',
    levelerLabel: 'موازن الصوت التلقائي (Leveler)',
    limiterLabel: 'مانع التشويش + Soft-Clip لحماية الصوت عند 1000%',
    limiterForcedLabel: 'مفعل تلقائياً عند الصوت فوق 100% لمنع التقطيع',
    rightClickTitle: 'تفعيل النقر يمين (كلك يمين)',
    rightClickEnabled: 'مفعل',
    rightClickSubTitle: 'السماح بكلك يمين وإظهار خيارات الفيديو',
    rightClickDesc:
      'يفك حظر النقر يمين ويتجاوز الطبقات الشفافة فوق الفيديو لإظهار قائمة المتصفح',
    rememberHost: (host) => `تذكر تفعيل النقر يمين تلقائياً لموقع ${host}`,
    developerLabel: 'تطوير: حسام حسن مجرشي',
    websiteLabel: 'الموقع والأعمال ↗',
    presets: {
      flat: 'افتراضي',
      deep_bass: 'بيز عميق',
      voice_clarity: 'وضوح الكلام',
      soft_boost: 'تخفيف الحدة',
      clean_boost: 'رفع نظيف',
    },
    channels: {
      stereo: 'ستيريو عادي',
      mono: 'دمج معاً (Mono)',
      copy_right: 'اليمين للجهتين',
      copy_left: 'اليسار للجهتين',
    },
    denoiseModels: {
      dfn3: 'DFN3 (افتراضي)',
      dpdfnet: 'DPDFNet 48k',
      gtcrn: 'GTCRN سريع',
    },
  },
  en: {
    subtitleFallback: 'All-in-One Media Control',
    resetAll: 'Reset All',
    langSwitchTitle: 'التبديل إلى العربية',
    langBadge: 'AR',
    globalTitle: 'Save & Apply Settings on All Sites',
    globalDescOn: 'Active: settings are saved and auto-applied across all websites & tabs',
    globalDescOff: 'Current tab only — enable to save across all sites',
    restrictedNotice:
      'Browser internal pages restrict video and audio modifications. Open a normal website to use these tools.',
    connectionError: 'Failed to connect to extension background service.',
    speedTitle: 'Video Speed',
    videosCount: (count) => `${count} video${count === 1 ? '' : 's'}`,
    includesFrames: 'Includes frames',
    audioTitle: 'Volume 1000%, AI Denoise & EQ',
    activeBadge: 'Active',
    resetAudio: 'Reset Audio',
    volumeLabel: 'Volume Boost (up to 1000%)',
    denoiseHeader: 'Neural Noise Reduction (Pre-Gain)',
    denoiseToggleLabel: 'Noise Reduction',
    denoiseStrengthLabel: 'Denoise Strength',
    denoiseModelLabel: 'Model Backend',
    denoiseStatusPrefix: 'Backend:',
    denoiseUnavailableNote: 'Neural noise reduction unavailable on this page/browser',
    denoiseStatus: {
      idle: 'Idle',
      dfn3: 'dfn3 (DeepFilterNet3)',
      dpdfnet: 'dpdfnet (DPDFNet 48k)',
      gtcrn: 'gtcrn (GTCRN Fast)',
      bypassed: 'bypassed',
      unavailable: 'unavailable',
    },
    channelFixHeader: 'Fix One-Sided Audio (Play Left & Right Together)',
    eqHeader: 'Equalizer & Clean Loudness (Active even at 1000%)',
    bassLabel: 'Bass (110 Hz)',
    sharpnessLabel: 'Sharpness / Treble (3.5 kHz)',
    sharpnessMin: 'Softer (-15)',
    sharpnessMax: 'Sharper (+15)',
    deHarshLabel: 'De-Harsh Cut (5 kHz)',
    clarityLabel: 'Voice Clarity (1.5 kHz)',
    levelerLabel: 'Clean Loudness Leveler',
    limiterLabel: 'Limiter + Soft-Clip (Anti-clip at 1000%)',
    limiterForcedLabel: 'Forced ON automatically when volume > 100%',
    rightClickTitle: 'Enable Right-Click',
    rightClickEnabled: 'On',
    rightClickSubTitle: 'Allow Right-Click & Video Context Menu',
    rightClickDesc:
      'Unblocks right-click and bypasses transparent video overlays to reveal native browser options',
    rememberHost: (host) => `Auto-enable right-click on ${host}`,
    developerLabel: 'Dev: Hossam Hassan Majrashi',
    websiteLabel: 'Portfolio & Works ↗',
    presets: {
      flat: 'Flat',
      deep_bass: 'Deep Bass',
      voice_clarity: 'Voice',
      soft_boost: 'Soft Boost',
      clean_boost: 'Clean Boost',
    },
    channels: {
      stereo: 'Stereo',
      mono: 'Combine (Mono)',
      copy_right: 'Right → Both',
      copy_left: 'Left → Both',
    },
    denoiseModels: {
      dfn3: 'DFN3 (Default)',
      dpdfnet: 'DPDFNet 48k',
      gtcrn: 'GTCRN Fast',
    },
  },
};
