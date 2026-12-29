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
  version: '1.0.2',
  buildNumber: 3,
  minSupportedBuildNumber: 1,
  publishedAt: '2026-12-29T03:50:00Z',
  releaseNotes: [
    '移动端桌面图标同步官网 ∞ 标识，全站字号收紧一档更清爽耐读',
    '「知识库智能助手」升级大圆角提问栏，新增画像与上下文动态推荐及一键换一批',
    '底部悬浮导航升级纯图标与按住横向滑动膨胀的水滴扩散滑块',
  ],
  android: {
    arm64: {
      url: 'https://files.scswiki.com/public/app/scswiki-v1.0.2-arm64-v8a.apk',
      bytes: 28354899,
      sha256: '8ba9a3dfe71fc4e6c21e9eb8698795487eaaf695b77bce97a21b34c5c4ab9285',
    },
    universal: {
      url: 'https://files.scswiki.com/public/app/scswiki-v1.0.2.apk',
      bytes: 80161505,
      sha256: '02f60e2e69c8e5fb03792402294e1f5104398765dbbf65e1f07671fcd82e9968',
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
