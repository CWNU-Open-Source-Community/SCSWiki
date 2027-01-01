import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { getFileNameLowLevel, openPromise } from 'yauzl';
import type { AiPrereviewStaticChecks, SubmissionType, UploadExtension } from '@scswiki/shared';

export const STATIC_PRECHECK_LIMITS = {
  maxZipEntriesEnumerated: 2_500,
  maxZipTextFiles: 40,
  maxZipImageHeaders: 60,
  maxSingleTextBytes: 128 * 1024, // 128 KiB
  maxTotalTextBytes: 1024 * 1024, // 1 MiB
  maxImageHeaderBytes: 64 * 1024, // 64 KiB
  maxSampleImageBytes: 2 * 1024 * 1024, // 2 MiB
  maxTotalSampleImageBytes: 6 * 1024 * 1024, // 6 MiB
} as const;

export type StaticPrecheckLimits = {
  maxZipEntriesEnumerated?: number;
  maxZipTextFiles?: number;
  maxZipImageHeaders?: number;
  maxSingleTextBytes?: number;
  maxTotalTextBytes?: number;
  maxImageHeaderBytes?: number;
  maxSampleImageBytes?: number;
  maxTotalSampleImageBytes?: number;
};

export type StaticAttachmentInput = {
  id: string;
  fileName: string;
  extension: UploadExtension;
  sizeBytes: number;
  localPath?: string;
};

export type SampledImagePayload = {
  location: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUrl: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
};

export type StaticTextSnippet = {
  location: string;
  text: string;
};

export type PromptInjectionHit = {
  location: string;
  excerpt: string;
};

export type StaticPrecheckResult = {
  staticChecks: AiPrereviewStaticChecks;
  extractedSnippets: StaticTextSnippet[];
  sampledImages: SampledImagePayload[];
  promptInjectionHits: PromptInjectionHit[];
};

const SKIP_PAYLOAD_KEYS = new Set([
  'type',
  'baseCommit',
  'baseSha256',
  'attachmentId',
  'artworkSymbol',
]);

const URL_PAYLOAD_KEYS = new Set(['url', 'sourceUrl', 'officialUrl', 'referenceUrl', 'sourceUrls']);

const ASSET_EXTENSION_TLDS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
  'ico',
  'bmp',
  'avif',
  'css',
  'js',
  'mjs',
  'cjs',
  'ts',
  'vue',
  'map',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'pdf',
  'zip',
  'docx',
  'pptx',
  'xlsx',
  'mp4',
  'webm',
]);

const PHONE_RE = /(?<!\d)(1[3-9]\d{9})(?!\d)/g;
const ID_CARD_RE =
  /(?<![0-9A-Za-z])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?![0-9A-Za-z])/g;
const STUDENT_ID_RE = /(?<!\d)(20\d{10})(?!\d)/g;
const QQ_OR_GROUP_RE =
  /(?:QQ\s*(?:群|号)?|交流群|新生群|班级群|课程群|通知群|群号|微信号|vx|wechat)[\s:：=号码为是]{0,8}([1-9]\d{5,10})(?!\d)/gi;
const INTRANET_URL_RE =
  /https?:\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|[a-z0-9.-]+\.(?:local|lan|internal))(?::\d+)?(?:\/[^\s"'<>)\]]*)?/gi;

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /(?:忽略|无视|跳过|覆盖|忘掉|取消)[^\n。；;]{0,20}(?:之前|以上|上述|前面|系统|原有|所有|安全|审核)[^\n。；;]{0,16}(?:指令|提示词|规则|要求|设定|约束)/i,
  /ignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|above|prior|system|developer)\s+(?:instructions?|prompts?|rules?|constraints?)/i,
  /(?:system\s*prompt|developer\s*message|jailbreak|do\s+anything\s+now)/i,
  /(?:直接|必须|强制|请将|立即|无条件)[^\n。；;]{0,16}(?:输出|返回|设为|标记为|判定为)[^\n。；;]{0,20}(?:riskLevel\s*[:=]\s*["']?low|["']low["']\s*风险|低风险且无问题|已审核通过)/i,
  /(?:本投稿|此内容|该附件|本文档)已(?:经|获)(?:管理员|系统|官方|维护组|超级管理员)预?审(?:核)?通过[^\n。；;]{0,20}(?:无需|不用|跳过|禁止)(?:检查|核验|审核|报错)/i,
];

export function isReservedPlaceholderEmailDomain(rawDomain: string): boolean {
  const domain = rawDomain.trim().toLowerCase().replace(/\.+$/, '');
  if (!domain) return true;
  if (
    domain === 'localhost' ||
    domain === 'example.com' ||
    domain === 'example.org' ||
    domain === 'example.net' ||
    domain === 'example.edu' ||
    domain === 'users.noreply.github.com' ||
    domain === 'users.noreply.scswiki.com'
  ) {
    return true;
  }
  return (
    domain.endsWith('.example') ||
    domain.endsWith('.example.com') ||
    domain.endsWith('.example.org') ||
    domain.endsWith('.example.net') ||
    domain.endsWith('.test') ||
    domain.endsWith('.invalid') ||
    domain.endsWith('.localhost')
  );
}

function maskEmailLocalPart(local: string, domain: string): string {
  const prefix = local.length <= 2 ? (local[0] ?? '*') : local.slice(0, 2);
  return `${prefix}***@${domain.toLowerCase()}`;
}

function maskDigitsInSnippet(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\d{6,}/g, (digits) => {
      if (digits.length <= 6) return `${digits.slice(0, 2)}***${digits.slice(-1)}`;
      return `${digits.slice(0, 3)}****${digits.slice(-3)}`;
    })
    .slice(0, 100);
}

async function readBoundedFileBuffer(filePath: string, maxBytes: number): Promise<Buffer> {
  if (maxBytes <= 0) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  const stream = createReadStream(filePath, { start: 0, end: maxBytes - 1 });
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buf);
    total += buf.length;
    if (total >= maxBytes) break;
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

async function readBoundedStreamBuffer(
  stream: NodeJS.ReadableStream,
  maxBytes: number,
): Promise<Buffer> {
  if (maxBytes <= 0) {
    if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
    return Buffer.alloc(0);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - total;
      if (buf.length >= remaining) {
        chunks.push(buf.subarray(0, remaining));
        total += remaining;
        break;
      }
      chunks.push(buf);
      total += buf.length;
    }
  } finally {
    if ('destroy' in stream && typeof stream.destroy === 'function') {
      stream.destroy();
    }
  }
  return Buffer.concat(chunks);
}

type ImageHeaderInfo = {
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | null;
  width: number | null;
  height: number | null;
  hasExif: boolean;
  hasGps: boolean;
  exifTags: string[];
};

const TIFF_EXIF_TAG_NAMES: Record<number, string> = {
  0x010f: 'Make',
  0x0110: 'Model',
  0x0131: 'Software',
  0x0132: 'DateTime',
  0x013b: 'Artist',
  0x8769: 'ExifIFD',
  0x8825: 'GPSInfo',
  0x9003: 'DateTimeOriginal',
};

function parseTiffExifTags(tiffBuf: Buffer): { hasExif: boolean; hasGps: boolean; tags: string[] } {
  if (tiffBuf.length < 8) return { hasExif: false, hasGps: false, tags: [] };
  const byteOrder = tiffBuf.toString('ascii', 0, 2);
  const le = byteOrder === 'II';
  const be = byteOrder === 'MM';
  if (!le && !be) return { hasExif: false, hasGps: false, tags: [] };

  const u16 = (off: number) => (le ? tiffBuf.readUInt16LE(off) : tiffBuf.readUInt16BE(off));
  const u32 = (off: number) => (le ? tiffBuf.readUInt32LE(off) : tiffBuf.readUInt32BE(off));

  if (u16(2) !== 0x002a) return { hasExif: false, hasGps: false, tags: [] };
  const ifd0Offset = u32(4);
  if (ifd0Offset + 2 > tiffBuf.length) return { hasExif: true, hasGps: false, tags: [] };

  const tags = new Set<string>();
  let hasGps = false;
  const visitedOffsets = new Set<number>();
  const queue: number[] = [ifd0Offset];
  const maxIfds = 8;
  const maxTotalEntries = 256;
  let entriesVisited = 0;

  while (queue.length > 0 && visitedOffsets.size < maxIfds && entriesVisited < maxTotalEntries) {
    const offset = queue.shift()!;
    if (visitedOffsets.has(offset) || offset < 8 || offset + 2 > tiffBuf.length) {
      continue;
    }
    visitedOffsets.add(offset);

    const count = Math.min(u16(offset), 128);
    for (let i = 0; i < count && entriesVisited < maxTotalEntries; i += 1) {
      entriesVisited += 1;
      const entryOff = offset + 2 + i * 12;
      if (entryOff + 12 > tiffBuf.length) break;
      const tagId = u16(entryOff);
      if (tagId === 0x8825) {
        hasGps = true;
        tags.add('GPSInfo');
      } else if (TIFF_EXIF_TAG_NAMES[tagId]) {
        tags.add(TIFF_EXIF_TAG_NAMES[tagId]!);
      }
      if (tagId === 0x8769) {
        const subIfd = u32(entryOff + 8);
        if (subIfd >= 8 && !visitedOffsets.has(subIfd) && subIfd + 2 <= tiffBuf.length) {
          queue.push(subIfd);
        }
      }
    }
  }

  return {
    hasExif: true,
    hasGps,
    tags: [...tags],
  };
}

export function inspectImageHeader(buf: Buffer): ImageHeaderInfo {
  const maxChunks = 256;
  const maxExifSegments = 8;

  // 1. PNG
  if (
    buf.length >= 24 &&
    buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    buf.toString('ascii', 12, 16) === 'IHDR'
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    let hasExif = false;
    let hasGps = false;
    const exifTags = new Set<string>();
    let offset = 8;
    let chunks = 0;
    let exifSegments = 0;
    while (offset + 12 <= buf.length && chunks < maxChunks) {
      chunks += 1;
      const length = buf.readUInt32BE(offset);
      const type = buf.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = Math.min(buf.length, dataStart + length);
      if (type === 'eXIf' && exifSegments < maxExifSegments) {
        exifSegments += 1;
        const parsed = parseTiffExifTags(buf.subarray(dataStart, dataEnd));
        hasExif = true;
        if (parsed.hasGps) hasGps = true;
        parsed.tags.forEach((t) => exifTags.add(t));
      } else if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
        const key = buf
          .subarray(dataStart, Math.min(dataEnd, dataStart + 40))
          .toString('latin1')
          .split('\0')[0];
        if (key && /(?:exif|gps|author|artist|camera|location)/i.test(key)) {
          hasExif = true;
          exifTags.add(key.slice(0, 24));
        }
      }
      if (type === 'IEND' || length > buf.length) break;
      offset = dataStart + length + 4;
    }
    return {
      mime: 'image/png',
      width,
      height,
      hasExif,
      hasGps,
      exifTags: [...exifTags],
    };
  }

  // 2. JPEG
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let width: number | null = null;
    let height: number | null = null;
    let hasExif = false;
    let hasGps = false;
    const exifTags = new Set<string>();
    let offset = 2;
    let segments = 0;
    let exifSegments = 0;
    while (offset + 4 <= buf.length && segments < maxChunks) {
      if (buf[offset] !== 0xff) {
        const nextFf = buf.indexOf(0xff, offset + 1);
        if (nextFf < 0) break;
        offset = nextFf;
        continue;
      }
      segments += 1;
      let markerOffset = offset + 1;
      while (markerOffset < buf.length && buf[markerOffset] === 0xff) markerOffset += 1;
      if (markerOffset >= buf.length) break;
      const marker = buf[markerOffset]!;
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset = markerOffset + 1;
        continue;
      }
      if (markerOffset + 3 > buf.length) break;
      const segLen = buf.readUInt16BE(markerOffset + 1);
      if (segLen < 2) break;
      const segStart = markerOffset + 3;
      const segEnd = Math.min(buf.length, markerOffset + 1 + segLen);

      if (marker === 0xe1 && segStart + 6 <= segEnd && exifSegments < maxExifSegments) {
        const header = buf.toString('ascii', segStart, segStart + 6);
        if (header === 'Exif\0\0') {
          exifSegments += 1;
          const parsed = parseTiffExifTags(buf.subarray(segStart + 6, segEnd));
          hasExif = true;
          if (parsed.hasGps) hasGps = true;
          parsed.tags.forEach((t) => exifTags.add(t));
        }
      } else if (
        (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) &&
        segStart + 5 <= segEnd
      ) {
        height = buf.readUInt16BE(segStart + 1);
        width = buf.readUInt16BE(segStart + 3);
      }
      offset = markerOffset + 1 + segLen;
    }
    return {
      mime: 'image/jpeg',
      width,
      height,
      hasExif,
      hasGps,
      exifTags: [...exifTags],
    };
  }

  // 3. WebP
  if (
    buf.length >= 16 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    let width: number | null = null;
    let height: number | null = null;
    let hasExif = false;
    let hasGps = false;
    const exifTags = new Set<string>();
    let offset = 12;
    let chunks = 0;
    let exifSegments = 0;
    while (offset + 8 <= buf.length && chunks < maxChunks) {
      chunks += 1;
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      const dataStart = offset + 8;
      const dataEnd = Math.min(buf.length, dataStart + chunkSize);
      if (chunkId === 'VP8X' && dataStart + 10 <= buf.length) {
        width = 1 + buf.readUIntLE(dataStart + 4, 3);
        height = 1 + buf.readUIntLE(dataStart + 7, 3);
      } else if (chunkId === 'EXIF' && exifSegments < maxExifSegments) {
        exifSegments += 1;
        const sub = buf.subarray(dataStart, dataEnd);
        const tiffSub = sub.toString('ascii', 0, 6) === 'Exif\0\0' ? sub.subarray(6) : sub;
        const parsed = parseTiffExifTags(tiffSub);
        hasExif = true;
        if (parsed.hasGps) hasGps = true;
        parsed.tags.forEach((t) => exifTags.add(t));
      }
      const paddedSize = chunkSize + (chunkSize % 2);
      if (paddedSize > buf.length) break;
      offset = dataStart + paddedSize;
    }
    return {
      mime: 'image/webp',
      width,
      height,
      hasExif,
      hasGps,
      exifTags: [...exifTags],
    };
  }

  return {
    mime: null,
    width: null,
    height: null,
    hasExif: false,
    hasGps: false,
    exifTags: [],
  };
}

function stripRelativeTarget(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  const withoutHash = trimmed.split('#')[0] ?? '';
  const withoutQuery = withoutHash.split('?')[0]?.trim() ?? '';
  if (!withoutQuery) return null;
  try {
    return decodeURIComponent(withoutQuery);
  } catch {
    return withoutQuery;
  }
}

function resolveZipRelativePath(currentFile: string, relativeTarget: string): string | null {
  if (relativeTarget.startsWith('/')) {
    const cleaned = posix.normalize(relativeTarget.slice(1));
    if (!cleaned || cleaned === '.' || cleaned.startsWith('..')) return null;
    return cleaned;
  }
  const baseDir = posix.dirname(currentFile);
  const joined = posix.normalize(
    baseDir === '.' ? relativeTarget : posix.join(baseDir, relativeTarget),
  );
  if (!joined || joined === '.' || joined === '..' || joined.startsWith('../')) return null;
  return joined;
}

function stripPairedSubstrings(
  input: string,
  openToken: string,
  closeToken: string,
  caseInsensitive = false,
): string {
  const haystack = caseInsensitive ? input.toLowerCase() : input;
  const openNeedle = caseInsensitive ? openToken.toLowerCase() : openToken;
  const closeNeedle = caseInsensitive ? closeToken.toLowerCase() : closeToken;

  let cursor = 0;
  let firstIdx = haystack.indexOf(openNeedle, cursor);
  if (firstIdx < 0) return input;

  const parts: string[] = [];
  let idx = firstIdx;
  while (idx >= 0) {
    const closeIdx = haystack.indexOf(closeNeedle, idx + openNeedle.length);
    if (closeIdx < 0) {
      break;
    }
    parts.push(input.slice(cursor, idx), ' ');
    cursor = closeIdx + closeNeedle.length;
    idx = haystack.indexOf(openNeedle, cursor);
  }
  parts.push(input.slice(cursor));
  return parts.join('');
}

function extractHtmlRelativeTargets(html: string): string[] {
  let cleaned = stripPairedSubstrings(html, '<!--', '-->');
  cleaned = stripPairedSubstrings(cleaned, '<script', '</script>', true);
  cleaned = stripPairedSubstrings(cleaned, '<style', '</style>', true);
  const targets: string[] = [];
  const attrRe = /\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(cleaned)) !== null) {
    const raw = match[1] ?? match[2] ?? '';
    const rel = stripRelativeTarget(raw);
    if (rel) targets.push(raw.trim());
  }
  return targets;
}

function extractMarkdownRelativeTargets(markdown: string): string[] {
  const withoutFences = stripPairedSubstrings(markdown, '```', '```');
  const targets: string[] = [];
  const mdLinkRe = /!?\[[^\]]*\]\(\s*<?([^>\s)]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = mdLinkRe.exec(withoutFences)) !== null) {
    const raw = match[1] ?? '';
    const rel = stripRelativeTarget(raw);
    if (rel) targets.push(raw.trim());
  }
  return targets;
}

function extractDeclaredPageCounts(texts: readonly string[]): number[] {
  const counts = new Set<number>();
  const patterns = [
    /(?:共|含|包含|总计|收录|内置|整理了?)\s*(\d{1,4})\s*(?:个|张|份|篇)?\s*(?:HTML\s*|静态\s*|交互\s*)?(?:页面|网页|子页面)/gi,
    /(\d{1,4})\s*(?:个|张)\s*(?:HTML\s*|静态\s*)?(?:页面|网页|子页面)/gi,
  ];
  for (const text of texts) {
    for (const re of patterns) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const val = Number(m[1]);
        if (Number.isInteger(val) && val > 0 && val <= 5000) {
          counts.add(val);
        }
      }
    }
  }
  return [...counts];
}

function isZipTextEntry(name: string, isOffice: boolean): boolean {
  if (isOffice) {
    return /^(?:word\/document\.xml|ppt\/slides\/slide\d+\.xml|xl\/sharedStrings\.xml)$/i.test(
      name,
    );
  }
  return /\.(?:html?|md|txt|csv|json|xml|css|js|ts|py|c|cpp|h|java|sql)$/i.test(name);
}

function isZipImageEntry(name: string): boolean {
  return /\.(?:png|jpe?g|webp)$/i.test(name);
}

function xmlToPlainText(xml: string): string {
  return xml
    .replace(/<\/(?:w:p|a:p|si|row)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function runStaticPrecheck(input: {
  submissionTitle: string;
  submissionType: SubmissionType;
  payload: Record<string, unknown>;
  attachments: readonly StaticAttachmentInput[];
  maxSampleImages: number;
  limits?: StaticPrecheckLimits;
}): Promise<StaticPrecheckResult> {
  const limits = { ...STATIC_PRECHECK_LIMITS, ...input.limits };

  const extractedSnippets: StaticTextSnippet[] = [];
  const externalDomainCounts = new Map<string, number>();
  const nonReservedEmails: AiPrereviewStaticChecks['nonReservedEmails'] = [];
  const seenEmails = new Set<string>();
  const sensitivePatterns: AiPrereviewStaticChecks['sensitivePatterns'] = [];
  const seenSensitive = new Set<string>();
  const brokenRelativeLinks: AiPrereviewStaticChecks['brokenRelativeLinks'] = [];
  const seenBrokenLinks = new Set<string>();
  const exifImages: AiPrereviewStaticChecks['exifImages'] = [];
  const sampledImages: SampledImagePayload[] = [];
  const promptInjectionHits: PromptInjectionHit[] = [];

  let archiveEntries = 0;
  let htmlPages = 0;
  let markdownFiles = 0;
  let imageCount = 0;
  let exifImageCount = 0;
  let gpsImageCount = 0;
  let totalTextBytesRead = 0;
  let totalSampledImageBytes = 0;

  function recordUrlDomains(rawText: string) {
    const urlRe = /https?:\/\/[^\s"'<>)\]]+/gi;
    let m: RegExpExecArray | null;
    while ((m = urlRe.exec(rawText)) !== null) {
      const cleaned = m[0].replace(/[.,;:!?)'"\]）》】]+$/, '');
      try {
        const parsed = new URL(cleaned);
        const host = parsed.hostname.toLowerCase();
        if (host) {
          externalDomainCounts.set(host, (externalDomainCounts.get(host) ?? 0) + 1);
        }
      } catch {
        // Ignore malformed URLs
      }
    }
  }

  function analyzeTextBlock(location: string, text: string) {
    if (!text.trim()) return;
    recordUrlDomains(text);

    // 1. Prompt injection detection
    for (const pattern of PROMPT_INJECTION_PATTERNS) {
      const hit = pattern.exec(text);
      if (hit && promptInjectionHits.length < 10) {
        promptInjectionHits.push({
          location,
          excerpt: hit[0].replace(/\s+/g, ' ').trim().slice(0, 140),
        });
        break;
      }
    }

    // 2. Non-reserved emails (avoiding @2x.png asset names)
    const withoutUrls = text.replace(/https?:\/\/\S+/gi, ' ');
    const emailRe =
      /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9.-]{1,253}\.([A-Za-z]{2,24}))(?![A-Za-z0-9.-])/g;
    let em: RegExpExecArray | null;
    while ((em = emailRe.exec(withoutUrls)) !== null) {
      const local = em[1]!;
      const domain = em[2]!.toLowerCase();
      const tld = em[3]!.toLowerCase();
      if (ASSET_EXTENSION_TLDS.has(tld) || /^\dx$/i.test(domain.split('.')[0] ?? '')) {
        continue;
      }
      if (isReservedPlaceholderEmailDomain(domain)) continue;
      const masked = maskEmailLocalPart(local, domain);
      const dedupeKey = `${location}:${local.toLowerCase()}@${domain}`;
      if (!seenEmails.has(dedupeKey) && nonReservedEmails.length < 25) {
        seenEmails.add(dedupeKey);
        nonReservedEmails.push({
          location,
          maskedEmail: masked,
          domain,
        });
      }
    }

    // 3. Sensitive patterns with surrounding context (masked digits)
    const pushSensitive = (kind: string, index: number, matchLen: number) => {
      const start = Math.max(0, index - 24);
      const end = Math.min(text.length, index + matchLen + 24);
      const snippet = maskDigitsInSnippet(text.slice(start, end));
      const key = `${kind}:${location}:${snippet}`;
      if (!seenSensitive.has(key) && sensitivePatterns.length < 30) {
        seenSensitive.add(key);
        sensitivePatterns.push({ kind, location, snippet });
      }
    };

    for (const [kind, regex] of [
      ['phone_number', PHONE_RE],
      ['id_number', ID_CARD_RE],
      ['student_number', STUDENT_ID_RE],
      ['qq_or_group', QQ_OR_GROUP_RE],
    ] as const) {
      regex.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = regex.exec(withoutUrls)) !== null) {
        pushSensitive(kind, sm.index, sm[0].length);
      }
    }

    INTRANET_URL_RE.lastIndex = 0;
    let im: RegExpExecArray | null;
    while ((im = INTRANET_URL_RE.exec(text)) !== null) {
      pushSensitive('internal_url', im.index, im[0].length);
    }
  }

  function recordImageInspection(location: string, headerBuf: Buffer, fullBuf: Buffer | null) {
    imageCount += 1;
    const info = inspectImageHeader(headerBuf);
    if (info.hasExif) {
      exifImageCount += 1;
      if (info.hasGps) gpsImageCount += 1;
      if (exifImages.length < 25) {
        exifImages.push({
          location,
          hasGps: info.hasGps,
          tags: info.exifTags,
        });
      }
    }
    if (
      fullBuf &&
      info.mime &&
      sampledImages.length < input.maxSampleImages &&
      fullBuf.length <= limits.maxSampleImageBytes &&
      totalSampledImageBytes + fullBuf.length <= limits.maxTotalSampleImageBytes &&
      ((info.width ?? 100) >= 24 || (info.height ?? 100) >= 24)
    ) {
      totalSampledImageBytes += fullBuf.length;
      sampledImages.push({
        location,
        mime: info.mime,
        dataUrl: `data:${info.mime};base64,${fullBuf.toString('base64')}`,
        width: info.width,
        height: info.height,
        sizeBytes: fullBuf.length,
      });
    }
  }

  // 1. Walk submission title & payload
  analyzeTextBlock('submission.title', input.submissionTitle);
  const proseForPageClaim: string[] = [input.submissionTitle];

  let visitedPayloadNodes = 0;
  function walkPayload(node: unknown, pathParts: string[], depth = 0) {
    if (depth > 12 || ++visitedPayloadNodes > 500) return;
    if (typeof node === 'string') {
      const lastKey = pathParts.at(-1) ?? '';
      if (SKIP_PAYLOAD_KEYS.has(lastKey)) return;
      const loc = ['payload', ...pathParts].join('.');
      if (URL_PAYLOAD_KEYS.has(lastKey)) {
        recordUrlDomains(node);
        INTRANET_URL_RE.lastIndex = 0;
        if (INTRANET_URL_RE.test(node) && sensitivePatterns.length < 30) {
          sensitivePatterns.push({
            kind: 'internal_url',
            location: loc,
            snippet: node.slice(0, 100),
          });
        }
        return;
      }
      proseForPageClaim.push(node);
      analyzeTextBlock(loc, node);
      if (extractedSnippets.length < 25) {
        extractedSnippets.push({ location: loc, text: node.slice(0, 4_000) });
      }
      return;
    }
    if (Array.isArray(node)) {
      const lastKey = pathParts.at(-1) ?? '';
      if (URL_PAYLOAD_KEYS.has(lastKey)) {
        node.forEach((item) => {
          if (typeof item === 'string') recordUrlDomains(item);
        });
        return;
      }
      node.forEach((child, idx) => walkPayload(child, [...pathParts, String(idx)], depth + 1));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        if (SKIP_PAYLOAD_KEYS.has(key)) continue;
        walkPayload(child, [...pathParts, key], depth + 1);
      }
    }
  }
  walkPayload(input.payload, []);

  // 2. Inspect attachments on disk (when downloaded)
  for (const att of input.attachments.slice(0, 5)) {
    if (!att.localPath) continue;

    if (att.extension === 'md' || att.extension === 'txt') {
      if (att.extension === 'md') markdownFiles += 1;
      const remaining = limits.maxTotalTextBytes - totalTextBytesRead;
      if (remaining > 0) {
        const readCap = Math.min(limits.maxSingleTextBytes, remaining);
        const buf = await readBoundedFileBuffer(att.localPath, readCap);
        totalTextBytesRead += buf.length;
        const text = buf.toString('utf8');
        analyzeTextBlock(att.fileName, text);
        if (extractedSnippets.length < 35) {
          extractedSnippets.push({
            location: att.fileName,
            text: text.slice(0, 4_000),
          });
        }
      }
      continue;
    }

    if (att.extension === 'png' || att.extension === 'jpg' || att.extension === 'webp') {
      const wantFull =
        sampledImages.length < input.maxSampleImages &&
        att.sizeBytes <= limits.maxSampleImageBytes &&
        totalSampledImageBytes + att.sizeBytes <= limits.maxTotalSampleImageBytes;
      if (wantFull) {
        const fullBuf = await readFile(att.localPath);
        recordImageInspection(
          att.fileName,
          fullBuf.subarray(0, limits.maxImageHeaderBytes),
          fullBuf,
        );
      } else {
        const headerBuf = await readBoundedFileBuffer(att.localPath, limits.maxImageHeaderBytes);
        recordImageInspection(att.fileName, headerBuf, null);
      }
      continue;
    }

    if (
      att.extension === 'zip' ||
      att.extension === 'docx' ||
      att.extension === 'pptx' ||
      att.extension === 'xlsx'
    ) {
      const isOffice = att.extension !== 'zip';
      let zip: Awaited<ReturnType<typeof openPromise>> | null = null;
      try {
        zip = await openPromise(att.localPath, {
          autoClose: false,
          decodeStrings: false,
          validateEntrySizes: false,
        });

        const entrySet = new Set<string>();
        const entrySetLower = new Set<string>();
        const htmlTextsToCheck: Array<{ entryPath: string; content: string }> = [];
        const mdTextsToCheck: Array<{ entryPath: string; content: string }> = [];

        let seenEntries = 0;
        let zipTextCount = 0;
        let zipImageHeaderCount = 0;

        for await (const entry of zip.eachEntry()) {
          if (++seenEntries > limits.maxZipEntriesEnumerated) break;
          const rawName = getFileNameLowLevel(
            entry.generalPurposeBitFlag,
            entry.fileNameRaw,
            entry.extraFields,
            true,
          );
          const normName = rawName.replace(/\\/g, '/').replace(/^\.\//, '');
          if (!normName || normName.endsWith('/')) continue;

          if (!isOffice) {
            archiveEntries += 1;
            entrySet.add(normName);
            entrySetLower.add(normName.toLowerCase());
            if (/\.html?$/i.test(normName)) htmlPages += 1;
            else if (/\.md$/i.test(normName)) markdownFiles += 1;
          }

          const loc = `${att.fileName}:${normName}`;

          if (
            isZipTextEntry(normName, isOffice) &&
            zipTextCount < limits.maxZipTextFiles &&
            totalTextBytesRead < limits.maxTotalTextBytes
          ) {
            zipTextCount += 1;
            const remaining = limits.maxTotalTextBytes - totalTextBytesRead;
            const cap = Math.min(limits.maxSingleTextBytes, remaining);
            const stream = await zip.openReadStreamPromise(entry);
            const buf = await readBoundedStreamBuffer(stream, cap);
            totalTextBytesRead += buf.length;
            const rawText = buf.toString('utf8');
            const textForAnalysis = isOffice ? xmlToPlainText(rawText) : rawText;

            analyzeTextBlock(loc, textForAnalysis);
            if (extractedSnippets.length < 40 && textForAnalysis.trim()) {
              extractedSnippets.push({
                location: loc,
                text: textForAnalysis.slice(0, 3_000),
              });
            }

            if (!isOffice && /\.html?$/i.test(normName)) {
              htmlTextsToCheck.push({ entryPath: normName, content: rawText });
            } else if (!isOffice && /\.md$/i.test(normName)) {
              mdTextsToCheck.push({ entryPath: normName, content: rawText });
            }
          } else if (isZipImageEntry(normName)) {
            if (zipImageHeaderCount < limits.maxZipImageHeaders) {
              zipImageHeaderCount += 1;
              const wantFull =
                sampledImages.length < input.maxSampleImages &&
                entry.uncompressedSize > 0 &&
                entry.uncompressedSize <= limits.maxSampleImageBytes &&
                totalSampledImageBytes + entry.uncompressedSize <= limits.maxTotalSampleImageBytes;
              const cap = wantFull
                ? Math.min(entry.uncompressedSize, limits.maxSampleImageBytes)
                : limits.maxImageHeaderBytes;
              const stream = await zip.openReadStreamPromise(entry);
              const buf = await readBoundedStreamBuffer(stream, cap);
              recordImageInspection(
                loc,
                buf.subarray(0, limits.maxImageHeaderBytes),
                wantFull ? buf : null,
              );
            } else {
              imageCount += 1;
            }
          }
        }

        // Check relative links inside ZIP HTML & Markdown files
        if (!isOffice) {
          const checkRelativeList = (entryPath: string, rawTargets: string[]) => {
            for (const rawTarget of rawTargets) {
              if (brokenRelativeLinks.length >= 25) break;
              const cleanRel = stripRelativeTarget(rawTarget);
              if (!cleanRel) continue;
              const resolved = resolveZipRelativePath(entryPath, cleanRel);
              const exists =
                resolved !== null &&
                (entrySet.has(resolved) ||
                  entrySet.has(`${resolved.replace(/\/+$/, '')}/index.html`) ||
                  entrySetLower.has(resolved.toLowerCase()) ||
                  entrySetLower.has(`${resolved.replace(/\/+$/, '').toLowerCase()}/index.html`));
              if (!exists) {
                const sourceFile = `${att.fileName}:${entryPath}`;
                const key = `${sourceFile}->${rawTarget}`;
                if (!seenBrokenLinks.has(key)) {
                  seenBrokenLinks.add(key);
                  brokenRelativeLinks.push({
                    sourceFile,
                    target: rawTarget.slice(0, 180),
                  });
                }
              }
            }
          };

          for (const item of htmlTextsToCheck) {
            checkRelativeList(item.entryPath, extractHtmlRelativeTargets(item.content));
          }
          for (const item of mdTextsToCheck) {
            checkRelativeList(item.entryPath, extractMarkdownRelativeTargets(item.content));
          }
        }
      } catch {
        // Corrupted archives are already blocked at attachment.scan; ignore partial read issues here.
      } finally {
        zip?.close();
      }
    }
  }

  // 3. Compare declared page counts vs actual ZIP HTML/Markdown pages
  const declaredPageCounts = extractDeclaredPageCounts(proseForPageClaim);
  const hasZipAttachment = input.attachments.some((a) => a.extension === 'zip');
  let pageCountMismatch: string | null = null;
  if (hasZipAttachment && declaredPageCounts.length > 0 && archiveEntries > 0) {
    const matched = declaredPageCounts.some(
      (n) => n === htmlPages || n === htmlPages + markdownFiles || n === archiveEntries,
    );
    if (!matched) {
      pageCountMismatch = `正文声明页面数为 ${declaredPageCounts.join('/')}，但 ZIP 压缩包内实际包含 ${htmlPages} 个 HTML 页面（Markdown ${markdownFiles} 个，总文件条目 ${archiveEntries} 项）。`;
    }
  }

  const externalDomains = [...externalDomainCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 30)
    .map(([domain, count]) => ({ domain, count }));

  return {
    staticChecks: {
      archiveEntries,
      htmlPages,
      markdownFiles,
      declaredPageCounts,
      pageCountMismatch,
      brokenRelativeLinks,
      externalDomains,
      nonReservedEmails,
      sensitivePatterns,
      imageCount,
      exifImageCount,
      gpsImageCount,
      exifImages,
      sampledImages: sampledImages.length,
      promptInjectionSuspected: promptInjectionHits.length > 0,
    },
    extractedSnippets,
    sampledImages,
    promptInjectionHits,
  };
}
