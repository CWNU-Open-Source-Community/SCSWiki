import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  courseMaterials,
  type CourseMaterials,
  type MaterialFile,
} from '../docs/.vitepress/materials';
import { materialCdnBase } from '../packages/shared/src/material-cdn';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const defaultPublicRoot = path.join(repoRoot, 'docs', 'public');

const validFileName = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+$/;
const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

// Strictly above the largest existing textbook cover image (~2.91 MB) while blocking oversized multi-MB raw photos.
export const MAX_PUBLIC_IMAGE_BYTES = 3 * 1024 * 1024;
export const PUBLIC_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif']);

function listFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
  });
}

export function isValidIsoDate(value: string): boolean {
  if (!isoDatePattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

const externalHref = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const sha256Hex = /^[0-9a-f]{64}$/;

// CI cannot stat an external object, so the registry must pin its identity.
export function checkExternalFile(file: MaterialFile, courseKey: string): string[] {
  const errors: string[] = [];
  const base = materialCdnBase(courseKey);
  const fileName = file.href.startsWith(base) ? file.href.slice(base.length) : '';
  if (!validFileName.test(fileName)) {
    errors.push(`external href must be ${base}<sha256-12>-<kebab-name>.<ext>, got ${file.href}`);
  }
  if (typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size <= 0) {
    errors.push('external file requires size as a positive integer in bytes');
  }
  if (typeof file.sha256 !== 'string' || !sha256Hex.test(file.sha256)) {
    errors.push('external file requires sha256 as 64 lowercase hex characters');
  } else if (fileName && !fileName.startsWith(`${file.sha256.slice(0, 12)}-`)) {
    errors.push('external filename must start with the first 12 characters of sha256');
  }
  return errors;
}

export function checkCourseMaterials(
  materials: Record<string, CourseMaterials> = courseMaterials,
  publicRoot = defaultPublicRoot,
): { errors: string[]; checkedFiles: number } {
  const errors: string[] = [];
  const seenHrefs = new Set<string>();
  const seenLegacyHrefs = new Set<string>();
  const materialsRoot = path.join(publicRoot, 'materials');

  for (const [courseKey, course] of Object.entries(materials)) {
    const expectedDirectory = `/materials/${courseKey}/`;

    if (course.directory !== expectedDirectory) {
      errors.push(
        `${courseKey}: directory should be ${expectedDirectory}, got ${course.directory}`,
      );
    }

    if (course.categories.length === 0) {
      errors.push(`${courseKey}: categories cannot be empty`);
    }

    for (const category of course.categories) {
      for (const resource of category.resources) {
        if (resource.files.length === 0) {
          errors.push(`${resource.title}: files cannot be empty`);
        }

        if (resource.status === '已授权公开') {
          if (typeof resource.permissionNote !== 'string' || !resource.permissionNote.trim()) {
            errors.push(
              `${courseKey} / ${resource.title}: status "已授权公开" requires a non-empty permissionNote`,
            );
          }
          if (typeof resource.reviewedAt !== 'string' || !isValidIsoDate(resource.reviewedAt)) {
            errors.push(
              `${courseKey} / ${resource.title}: status "已授权公开" requires reviewedAt in YYYY-MM-DD format`,
            );
          }
        }

        for (const file of resource.files) {
          const external = externalHref.test(file.href);
          if (external) {
            for (const message of checkExternalFile(file, courseKey)) {
              errors.push(`${resource.title} / ${file.title}: ${message}`);
            }
          } else if (!file.href.startsWith(expectedDirectory)) {
            errors.push(
              `${resource.title} / ${file.title}: href must start with ${expectedDirectory}`,
            );
          }

          if (seenHrefs.has(file.href)) {
            errors.push(`${resource.title} / ${file.title}: duplicate href ${file.href}`);
          }
          seenHrefs.add(file.href);

          const fileName = path.posix.basename(file.href);
          if (!validFileName.test(fileName)) {
            errors.push(
              `${resource.title} / ${file.title}: filename must use lowercase ASCII kebab-case, got ${fileName}`,
            );
          }

          const filePath = path.join(publicRoot, decodeURI(file.href));
          if (!external && !existsSync(filePath)) {
            errors.push(
              `${resource.title} / ${file.title}: file does not exist at docs/public${decodeURI(
                file.href,
              )}`,
            );
          }

          const extension = path.extname(file.href).slice(1).toUpperCase();
          if (file.format !== extension) {
            errors.push(
              `${resource.title} / ${file.title}: format should be ${extension}, got ${file.format}`,
            );
          }

          for (const legacyHref of file.legacyHrefs ?? []) {
            if (!legacyHref.startsWith(expectedDirectory)) {
              errors.push(
                `${resource.title} / ${file.title}: legacyHref must start with ${expectedDirectory}`,
              );
            }
            if (seenLegacyHrefs.has(legacyHref)) {
              errors.push(`${resource.title} / ${file.title}: duplicate legacyHref ${legacyHref}`);
            }
            seenLegacyHrefs.add(legacyHref);
          }
        }
      }
    }
  }

  // A retired address must not stay registered or keep a second copy of the file.
  for (const legacyHref of seenLegacyHrefs) {
    if (seenHrefs.has(legacyHref) || existsSync(path.join(publicRoot, decodeURI(legacyHref)))) {
      errors.push(`legacyHref is still in use: ${legacyHref}`);
    }
  }

  for (const filePath of listFiles(materialsRoot)) {
    const href = `/${path.relative(publicRoot, filePath).split(path.sep).join('/')}`;
    if (!seenHrefs.has(href)) {
      errors.push(`unregistered material file: docs/public${href}`);
    }
  }

  return { errors, checkedFiles: seenHrefs.size };
}

export function checkPublicImageSizes(
  publicRoot = defaultPublicRoot,
  maxBytes = MAX_PUBLIC_IMAGE_BYTES,
): { errors: string[]; checkedImages: number } {
  const errors: string[] = [];
  let checkedImages = 0;

  for (const filePath of listFiles(publicRoot)) {
    const ext = path.extname(filePath).toLowerCase();
    if (!PUBLIC_IMAGE_EXTENSIONS.has(ext)) {
      continue;
    }
    checkedImages += 1;
    const size = statSync(filePath).size;
    if (size > maxBytes) {
      const rel = path.relative(publicRoot, filePath).split(path.sep).join('/');
      errors.push(
        `oversized public image: docs/public/${rel} (${size} bytes exceeds limit ${maxBytes} bytes)`,
      );
    }
  }

  return { errors, checkedImages };
}

function main() {
  const materialResult = checkCourseMaterials(courseMaterials, defaultPublicRoot);
  const imageResult = checkPublicImageSizes(defaultPublicRoot, MAX_PUBLIC_IMAGE_BYTES);
  const errors = [...materialResult.errors, ...imageResult.errors];

  if (errors.length > 0) {
    console.error(errors.map((error) => `- ${error}`).join('\n'));
    process.exit(1);
  }

  console.log(
    `Checked ${materialResult.checkedFiles} material files and ${imageResult.checkedImages} public images.`,
  );
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  main();
}
