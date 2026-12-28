import {
  extractUrlFilename,
  formatApkMegabytesLabel,
  MOBILE_APP_RELEASE_MANIFEST,
} from '../../mobile-app-release';
import { buildQrSvgGeometry, type QrSvgGeometry } from './qr-svg';

export const MOBILE_APP_VERSION = `Android v${MOBILE_APP_RELEASE_MANIFEST.version}`;
export const MOBILE_APP_SECTION_ID = 'mobile-app';
export const MOBILE_APP_NAV_TEXT = '手机 App';
export const MOBILE_APP_NAV_HREF = `/#${MOBILE_APP_SECTION_ID}`;

export const MOBILE_APP_ARM64_APK_URL = MOBILE_APP_RELEASE_MANIFEST.android.arm64.url;
export const MOBILE_APP_ARM64_APK_BYTES = MOBILE_APP_RELEASE_MANIFEST.android.arm64.bytes;
export const MOBILE_APP_ARM64_FILENAME = extractUrlFilename(MOBILE_APP_ARM64_APK_URL);
export const MOBILE_APP_ARM64_SIZE_LABEL = formatApkMegabytesLabel(MOBILE_APP_ARM64_APK_BYTES);

export const MOBILE_APP_UNIVERSAL_APK_URL = MOBILE_APP_RELEASE_MANIFEST.android.universal.url;
export const MOBILE_APP_UNIVERSAL_APK_BYTES = MOBILE_APP_RELEASE_MANIFEST.android.universal.bytes;
export const MOBILE_APP_UNIVERSAL_FILENAME = extractUrlFilename(MOBILE_APP_UNIVERSAL_APK_URL);
export const MOBILE_APP_UNIVERSAL_SIZE_LABEL = formatApkMegabytesLabel(
  MOBILE_APP_UNIVERSAL_APK_BYTES,
);

export type MobileAppFeature = {
  readonly id: 'personalized' | 'papers' | 'assistant';
  readonly title: string;
  readonly description: string;
};

export const MOBILE_APP_FEATURES: readonly MobileAppFeature[] = [
  {
    id: 'personalized',
    title: '年级×专业定制',
    description: '匹配培养方案与核心课',
  },
  {
    id: 'papers',
    title: '试卷在线直开',
    description: '142 篇离线秒搜 · 按需下载',
  },
  {
    id: 'assistant',
    title: 'AI 随身快问',
    description: '自带专业背景 · 直达出处',
  },
] as const;

let cachedBandQr: QrSvgGeometry | undefined;
let cachedModalQr: QrSvgGeometry | undefined;

export function getMobileAppBandQr(): QrSvgGeometry {
  cachedBandQr ??= buildQrSvgGeometry(MOBILE_APP_ARM64_APK_URL, { ecc: 'M', margin: 3 });
  return cachedBandQr;
}

export function getMobileAppModalQr(): QrSvgGeometry {
  cachedModalQr ??= buildQrSvgGeometry(MOBILE_APP_ARM64_APK_URL, { ecc: 'M', margin: 4 });
  return cachedModalQr;
}
