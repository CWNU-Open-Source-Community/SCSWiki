import { describe, expect, it } from 'vitest';
import siteConfig from '../config';
import { MOBILE_APP_RELEASE_MANIFEST } from '../mobile-app-release';
import {
  getMobileAppBandQr,
  getMobileAppModalQr,
  MOBILE_APP_ARM64_APK_BYTES,
  MOBILE_APP_ARM64_APK_URL,
  MOBILE_APP_ARM64_FILENAME,
  MOBILE_APP_ARM64_SIZE_LABEL,
  MOBILE_APP_FEATURES,
  MOBILE_APP_NAV_HREF,
  MOBILE_APP_NAV_TEXT,
  MOBILE_APP_UNIVERSAL_APK_BYTES,
  MOBILE_APP_UNIVERSAL_APK_URL,
  MOBILE_APP_UNIVERSAL_FILENAME,
  MOBILE_APP_UNIVERSAL_SIZE_LABEL,
  MOBILE_APP_VERSION,
} from '../theme/home/mobile-app';
import { encodeQrMatrix, renderQrSvg, type QrMatrix } from '../theme/home/qr-svg';

// Independent GF(256) syndrome & bitstream verifier to prove ISO/IEC 18004 scannability
function decodeByteModeVersion5M(qr: QrMatrix): string {
  expect(qr.version).toBe(5);
  expect(qr.size).toBe(37);
  const size = qr.size;

  // 1. Read 15-bit format info from both copies and verify exact parity
  const readBit = (r: number, c: number): number => (qr.modules[r]![c] ? 1 : 0);
  let copy1 = 0;
  for (let i = 0; i <= 5; i++) copy1 |= readBit(i, 8) << i;
  copy1 |= readBit(7, 8) << 6;
  copy1 |= readBit(8, 8) << 7;
  copy1 |= readBit(8, 7) << 8;
  for (let i = 9; i < 15; i++) copy1 |= readBit(8, 14 - i) << i;

  let copy2 = 0;
  for (let i = 0; i < 8; i++) copy2 |= readBit(8, size - 1 - i) << i;
  for (let i = 8; i < 15; i++) copy2 |= readBit(size - 15 + i, 8) << i;

  expect(copy1).toBe(copy2);
  expect(readBit(size - 8, 8)).toBe(1); // Dark module

  const rawFormat = copy1 ^ 0x5412;
  const formatData = rawFormat >>> 10;
  const eccBits = formatData >>> 3;
  const mask = formatData & 0b111;
  expect(eccBits).toBe(0b00); // Level M
  expect(mask).toBe(qr.mask);

  // 2. Mark function modules for Version 5 (finders, separators, alignment at (30,30), timing, format)
  const isFunc = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const markBox = (top: number, left: number, h: number, w: number): void => {
    for (let r = Math.max(0, top); r < Math.min(size, top + h); r++) {
      for (let c = Math.max(0, left); c < Math.min(size, left + w); c++) {
        isFunc[r]![c] = true;
      }
    }
  };
  markBox(-1, -1, 9, 9);
  markBox(-1, size - 8, 9, 9);
  markBox(size - 8, -1, 9, 9);
  markBox(28, 28, 5, 5); // V5 alignment center (30, 30)
  for (let i = 0; i < size; i++) {
    isFunc[6]![i] = true;
    isFunc[i]![6] = true;
  }
  for (let i = 0; i <= 8; i++) {
    isFunc[8]![i] = true;
    isFunc[i]![8] = true;
  }
  for (let i = 0; i < 8; i++) isFunc[8]![size - 1 - i] = true;
  for (let i = 0; i < 8; i++) isFunc[size - 1 - i]![8] = true;

  const maskFn = (r: number, c: number): boolean => {
    switch (mask) {
      case 0:
        return (r + c) % 2 === 0;
      case 1:
        return r % 2 === 0;
      case 2:
        return c % 3 === 0;
      case 3:
        return (r + c) % 3 === 0;
      case 4:
        return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5:
        return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7:
        return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default:
        return false;
    }
  };

  // 3. Extract 134 interleaved codewords
  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r]![c]) continue;
        const unmasked = qr.modules[r]![c]! !== maskFn(r, c);
        bits.push(unmasked ? 1 : 0);
      }
    }
  }
  expect(bits.length).toBe(1079); // 134 * 8 + 7 remainder bits

  const codewords = new Uint8Array(134);
  for (let i = 0; i < 134; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b]!;
    codewords[i] = val;
  }

  // 4. De-interleave 2 blocks of (67, 43) and verify RS syndromes == 0 over GF(256)
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    exp[i + 255] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }

  const block0 = new Uint8Array(67);
  const block1 = new Uint8Array(67);
  for (let i = 0; i < 43; i++) {
    block0[i] = codewords[i * 2]!;
    block1[i] = codewords[i * 2 + 1]!;
  }
  for (let i = 0; i < 24; i++) {
    block0[43 + i] = codewords[86 + i * 2]!;
    block1[43 + i] = codewords[86 + i * 2 + 1]!;
  }

  for (const blk of [block0, block1]) {
    for (let s = 0; s < 24; s++) {
      let syn = 0;
      for (const byte of blk) {
        if (syn !== 0) {
          syn = exp[log[syn]! + s]!;
        }
        syn ^= byte;
      }
      expect(syn).toBe(0);
    }
  }

  // 5. Reassemble 86 data codewords and decode Byte-mode stream
  const data = new Uint8Array(86);
  data.set(block0.subarray(0, 43), 0);
  data.set(block1.subarray(0, 43), 43);

  const dataBits: number[] = [];
  for (const byte of data) {
    for (let b = 7; b >= 0; b--) dataBits.push((byte >>> b) & 1);
  }
  const readField = (start: number, len: number): number => {
    let v = 0;
    for (let i = 0; i < len; i++) v = (v << 1) | dataBits[start + i]!;
    return v;
  };

  expect(readField(0, 4)).toBe(0b0100); // Byte mode
  const byteLen = readField(4, 8);
  const payload = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    payload[i] = readField(12 + i * 8, 8);
  }
  return new TextDecoder().decode(payload);
}

describe('v02 homepage mobile app config, cloud direct URLs & pure-SVG QR encoder', () => {
  it('uses exact files.scswiki.com cloud direct-download APK URLs synced 1:1 with MOBILE_APP_RELEASE_MANIFEST and zero GitHub links', () => {
    expect(MOBILE_APP_VERSION).toBe('Android v1.0.2');
    expect(MOBILE_APP_RELEASE_MANIFEST.buildNumber).toBe(3);
    expect(MOBILE_APP_ARM64_APK_URL).toBe(
      'https://files.scswiki.com/public/app/scswiki-v1.0.2-arm64-v8a.apk',
    );
    expect(MOBILE_APP_ARM64_APK_URL).toBe(MOBILE_APP_RELEASE_MANIFEST.android.arm64.url);
    expect(MOBILE_APP_ARM64_APK_BYTES).toBe(28354899);
    expect(MOBILE_APP_ARM64_FILENAME).toBe('scswiki-v1.0.2-arm64-v8a.apk');
    expect(MOBILE_APP_ARM64_SIZE_LABEL).toBe('27 MB');
    expect(MOBILE_APP_RELEASE_MANIFEST.android.arm64.sha256).toBe(
      '8ba9a3dfe71fc4e6c21e9eb8698795487eaaf695b77bce97a21b34c5c4ab9285',
    );

    expect(MOBILE_APP_UNIVERSAL_APK_URL).toBe(
      'https://files.scswiki.com/public/app/scswiki-v1.0.2.apk',
    );
    expect(MOBILE_APP_UNIVERSAL_APK_URL).toBe(MOBILE_APP_RELEASE_MANIFEST.android.universal.url);
    expect(MOBILE_APP_UNIVERSAL_APK_BYTES).toBe(80161505);
    expect(MOBILE_APP_UNIVERSAL_FILENAME).toBe('scswiki-v1.0.2.apk');
    expect(MOBILE_APP_UNIVERSAL_SIZE_LABEL).toBe('76 MB');
    expect(MOBILE_APP_RELEASE_MANIFEST.android.universal.sha256).toBe(
      '02f60e2e69c8e5fb03792402294e1f5104398765dbbf65e1f07671fcd82e9968',
    );

    expect(MOBILE_APP_ARM64_APK_URL.toLowerCase()).not.toContain('github.com');
    expect(MOBILE_APP_UNIVERSAL_APK_URL.toLowerCase()).not.toContain('github.com');

    expect(MOBILE_APP_FEATURES.map((item) => item.title)).toEqual([
      '年级×专业定制',
      '试卷在线直开',
      'AI 随身快问',
    ]);
  });

  it('places 手机 App -> /#mobile-app immediately after 学院师资 in VitePress themeConfig.nav', () => {
    const themeNav = siteConfig.themeConfig?.nav ?? [];
    const titles = themeNav.map((item) => ('text' in item ? item.text : undefined));
    const facultyIdx = titles.indexOf('学院师资');
    expect(facultyIdx).toBeGreaterThanOrEqual(0);

    const appItem = themeNav[facultyIdx + 1];
    expect(appItem).toEqual({
      text: MOBILE_APP_NAV_TEXT,
      link: MOBILE_APP_NAV_HREF,
    });
  });

  it('encodes MOBILE_APP_ARM64_APK_URL into a valid ISO/IEC 18004 QR matrix & zero-CDN crisp SVG', () => {
    const matrix = encodeQrMatrix(MOBILE_APP_ARM64_APK_URL, 'M');
    expect(decodeByteModeVersion5M(matrix)).toBe(MOBILE_APP_ARM64_APK_URL);

    const bandQr = getMobileAppBandQr();
    const modalQr = getMobileAppModalQr();
    expect(bandQr.matrixSize).toBe(37);
    expect(bandQr.viewBoxSize).toBe(43);
    expect(modalQr.viewBoxSize).toBe(45);
    expect(bandQr.pathD).toMatch(/^M\d+,\d+h\d+v1h-\d+z/);

    const svg = renderQrSvg(MOBILE_APP_ARM64_APK_URL, {
      ariaLabel: '扫码下载 SCSWiki 手机版',
    });
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(svg).toContain('role="img"');
    const withoutXmlns = svg.replace('xmlns="http://www.w3.org/2000/svg"', '');
    expect(withoutXmlns).not.toContain('http://');
    expect(withoutXmlns).not.toContain('https://');
    expect(svg).not.toContain('<image');
  });
});
