import { resolve } from 'node:path';
import { docFileOf } from '@scswiki/shared';
import {
  buildAssistantChunksForPage,
  buildCourseMaterialChunks,
  parseAssistantMarkdown,
  type AssistantChunk,
} from '../../../scripts/assistant-index';
import { builtinCourseMaterials, type CourseMaterials } from '../../../docs/.vitepress/materials';
import type { CommunityMaterialEntry } from '../../../docs/.vitepress/community-materials';

export type Chunks = AssistantChunk[];
export function pageChunks(source: string, path: string) {
  const page = parseAssistantMarkdown(source, resolve(docFileOf(path)));
  return page ? buildAssistantChunksForPage(page) : [];
}
export function materialChunks(entry: CommunityMaterialEntry, full = false) {
  const courses: Record<string, CourseMaterials> = builtinCourseMaterials;
  const course = courses[entry.courseKey];
  const resource = full
    ? entry.resource
    : { ...entry.resource, files: entry.resource.files.map((f) => ({ ...f, href: '' })) };
  const categories = course.categories
    .filter((c) => c.title === entry.category)
    .map((c) => ({ ...c, resources: [resource] }));
  return buildCourseMaterialChunks({ [entry.courseKey]: { ...course, categories } }, new Map());
}
