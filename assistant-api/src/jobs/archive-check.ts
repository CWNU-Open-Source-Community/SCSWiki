import { open } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { openPromise, getFileNameLowLevel } from 'yauzl';
import { uploadTypes, type UploadExtension, type AttachmentRejectCode } from '@scswiki/shared';

export class ScanError extends Error {
  constructor(readonly code: AttachmentRejectCode) {
    super(code);
  }
}
type FileOptions = {
  legacy?: boolean;
  allowNested?: boolean;
  maxEntries?: number;
  maxBytes?: number;
  maxRatio?: number;
};
const office = { docx: 'word/document.xml', pptx: 'ppt/presentation.xml', xlsx: 'xl/workbook.xml' };
const magic = { png: '89504e470d0a1a0a', jpg: 'ffd8ff', pdf: '255044462d' };
const forbidden = /\.(?:exe|dll|scr|msi|bat|cmd|com|ps1|vbs|jar|apk|app|dmg|lnk)(?:\/|$)/i;
const unsafeName = /(?:^\/|^[a-z]:|\\|\0|(?:^|\/)\.\.(?:\/|$))/i;
const executable =
  /^(?:4d5a|7f454c46|feedfac[ef]|[cf]ffaedfe|cefaedfe|cffaedfe|cafebabe|bebafeca|cafebabf|bfbafeca)/;
const nestedMagic = /^(?:504b0[357]0[468]|526172211a07|377abcaf271c|1f8b)/;

async function archive(path: string, part: string | undefined, options: FileOptions) {
  const maxEntries = options.maxEntries ?? (options.legacy ? 20000 : 5000);
  const maxBytes = options.maxBytes ?? (options.legacy ? 1024 : 500) * 1024 * 1024;
  const maxRatio = options.maxRatio ?? 100;
  let entries = 0,
    inflatedBytes = 0;
  const nested: string[] = [];
  const names = new Set<string>();
  // Decode without filename normalization. Backslashes and traversal must be rejected,
  // including in a Unicode extra field or a mismatched local header.
  const zip = await openPromise(path, {
    autoClose: false,
    decodeStrings: false,
    validateEntrySizes: false,
  });
  try {
    if (zip.entryCount > maxEntries) throw new ScanError('archive_too_many_entries');
    for await (const entry of zip.eachEntry()) {
      if (++entries > maxEntries) throw new ScanError('archive_too_many_entries');
      const name = getFileNameLowLevel(
        entry.generalPurposeBitFlag,
        entry.fileNameRaw,
        entry.extraFields,
        true,
      );
      const local = await zip.readLocalFileHeaderPromise(entry);
      if (entry.isEncrypted() || local.generalPurposeBitFlag & 1)
        throw new ScanError('archive_encrypted');
      if (
        unsafeName.test(name) ||
        unsafeName.test(entry.fileNameRaw.toString()) ||
        ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
      )
        throw new ScanError('archive_path');
      if (
        !local.fileName.equals(entry.fileNameRaw) ||
        local.compressionMethod !== entry.compressionMethod ||
        names.has(name)
      )
        throw new ScanError('corrupt');
      names.add(name);
      if (forbidden.test(name) || forbidden.test(entry.fileNameRaw.toString()))
        throw new ScanError('archive_forbidden_file');
      let bytes = 0,
        crc = 0;
      let header: Buffer = Buffer.alloc(0);
      const stream = await zip.openReadStreamPromise(entry);
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        inflatedBytes += chunk.length;
        if (inflatedBytes > maxBytes) throw new ScanError('archive_too_large');
        if (inflatedBytes > zip.fileSize * maxRatio) throw new ScanError('archive_ratio');
        if (header.length < 262)
          header = Buffer.concat([header, chunk.subarray(0, 262 - header.length)]);
        crc = crc32(chunk, crc);
      }
      if (bytes !== entry.uncompressedSize || crc !== entry.crc32) throw new ScanError('corrupt');
      const prefix = header.subarray(0, 8).toString('hex');
      if (executable.test(prefix)) throw new ScanError('archive_forbidden_file');
      if (
        /\.(?:zip|rar|7z|tar|gz)$/i.test(name) ||
        nestedMagic.test(prefix) ||
        header.toString('ascii', 257, 262) === 'ustar'
      ) {
        if (!options.legacy || !options.allowNested) throw new ScanError('archive_nested');
        nested.push(name);
      }
    }
    if (part && (!names.has('[Content_Types].xml') || !names.has(part)))
      throw new ScanError('type_mismatch');
    return { entries, inflatedBytes, nested };
  } finally {
    zip.close();
  }
}

export async function checkFile(
  path: string,
  extension: UploadExtension,
  options: FileOptions = {},
) {
  const detectedMime = uploadTypes[extension].mime;
  const handle = await open(path, 'r');
  try {
    if (extension === 'txt' || extension === 'md') {
      const decoder = new TextDecoder('utf8', { fatal: true });
      let prefix = '';
      for await (const data of handle.createReadStream({
        autoClose: false,
      }) as AsyncIterable<Buffer>) {
        if (data.includes(0)) throw new ScanError('type_mismatch');
        const text = decoder.decode(data, { stream: true });
        if (prefix.length < 1024) prefix += text.trimStart().slice(0, 1024);
      }
      decoder.decode();
      if (/^(?:<!doctype\s+html|<html\b|<svg\b|<\?xml\b)/i.test(prefix))
        throw new ScanError('type_mismatch');
    } else {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0);
      const hex = buffer.subarray(0, bytesRead).toString('hex');
      if (extension === 'webp') {
        if (!/^52494646[0-9a-f]{8}57454250$/.test(hex)) throw new ScanError('type_mismatch');
      } else if (extension === 'pdf' || extension === 'png' || extension === 'jpg') {
        if (!hex.startsWith(magic[extension])) throw new ScanError('type_mismatch');
      } else {
        if (!hex.startsWith('504b0304')) throw new ScanError('type_mismatch');
        const detail = await archive(
          path,
          extension === 'zip' ? undefined : office[extension],
          options,
        );
        return { ...detail, detectedMime };
      }
    }
    return { entries: null, inflatedBytes: null, nested: [] as string[], detectedMime };
  } catch (error) {
    if (error instanceof ScanError) throw error;
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
    )
      throw new ScanError('type_mismatch');
    throw new ScanError('corrupt');
  } finally {
    await handle.close();
  }
}
