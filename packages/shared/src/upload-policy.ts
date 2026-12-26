const MiB = 1024 * 1024;

// B3.4. The MIME type is what the browser declares; the worker decides by magic bytes (B4.4).
export const uploadTypes = {
  pdf: { maxBytes: 50 * MiB, mime: 'application/pdf' },
  docx: {
    maxBytes: 50 * MiB,
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  pptx: {
    maxBytes: 50 * MiB,
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  },
  xlsx: {
    maxBytes: 50 * MiB,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
  zip: { maxBytes: 100 * MiB, mime: 'application/zip' },
  png: { maxBytes: 10 * MiB, mime: 'image/png' },
  jpg: { maxBytes: 10 * MiB, mime: 'image/jpeg' },
  webp: { maxBytes: 10 * MiB, mime: 'image/webp' },
  md: { maxBytes: 2 * MiB, mime: 'text/markdown' },
  txt: { maxBytes: 2 * MiB, mime: 'text/plain' },
} as const;
export type UploadExtension = keyof typeof uploadTypes;

export type UploadPolicy = {
  types: Readonly<Record<UploadExtension, { readonly maxBytes: number; readonly mime: string }>>;
  maxFilesPerSubmission: number;
  maxBytesPerSubmission: number;
  maxPresignsPerDay: number;
  maxBytesPerDay: number;
};

export const uploadPolicy: Readonly<UploadPolicy> = {
  types: uploadTypes,
  maxFilesPerSubmission: 5,
  maxBytesPerSubmission: 150 * MiB,
  maxPresignsPerDay: 20,
  maxBytesPerDay: 300 * MiB,
};

/** Accepted extension of a file name, lower-case and without the dot; null when it is not accepted. */
export function uploadExtensionOf(fileName: string): UploadExtension | null {
  const extension = /[^/\\]\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  return extension && Object.hasOwn(uploadTypes, extension) ? (extension as UploadExtension) : null;
}
