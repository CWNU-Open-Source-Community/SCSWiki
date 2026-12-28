export type MobileAppApkArtifact = {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
};

export type MobileAppReleaseManifest = {
  readonly schemaVersion: 1;
  readonly version: string;
  readonly buildNumber: number;
  readonly minSupportedBuildNumber: number;
  readonly publishedAt: string;
  readonly releaseNotes: readonly string[];
  readonly android: {
    readonly arm64: MobileAppApkArtifact;
    readonly universal: MobileAppApkArtifact;
  };
};

export const MOBILE_APP_RELEASE_FILE = 'app-release.json';

export const MOBILE_APP_RELEASE_MANIFEST: MobileAppReleaseManifest = {
  schemaVersion: 1,
  version: '1.0.1',
  buildNumber: 2,
  minSupportedBuildNumber: 1,
  publishedAt: '2026-12-28T17:55:00Z',
  releaseNotes: [
    '新增客户端版本自动检测、应用内云服务器高速下载与一键覆盖升级',
    '优化课程试卷 PDF 在线流式预览与按需离线下载体验',
    '完善全面屏底部弹出面板安全区间距与官网莫比乌斯品牌视觉',
  ],
  android: {
    arm64: {
      url: 'https://files.scswiki.com/public/app/scswiki-v1.0.1-arm64-v8a.apk',
      bytes: 28292258,
      sha256: '134fd9ebdca0c7a056967c95c690a0b5b1f9b65a863cda8cb78740f2011c9d44',
    },
    universal: {
      url: 'https://files.scswiki.com/public/app/scswiki-v1.0.1.apk',
      bytes: 80033328,
      sha256: '91cd0d6c8acfda0ec4f985257ec2b0e8d7d041dc0736bfae76031befce8388cf',
    },
  },
};

export function serializeMobileAppReleaseManifest(
  manifest: MobileAppReleaseManifest = MOBILE_APP_RELEASE_MANIFEST,
): string {
  return JSON.stringify(manifest, null, 2) + '\n';
}

export function formatApkMegabytesLabel(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function extractUrlFilename(url: string): string {
  const pathname = url.split(/[?#]/, 1)[0] ?? '';
  return pathname.slice(pathname.lastIndexOf('/') + 1);
}
