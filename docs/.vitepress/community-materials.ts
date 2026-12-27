import type { CourseMaterials, MaterialResource } from './materials';

export type CommunityMaterialEntry = {
  submissionId: string;
  courseKey: string;
  category: string;
  resource: MaterialResource;
};
export type CommunityMaterialsFile = { version: number; entries: CommunityMaterialEntry[] };

export function mergeCommunityMaterials<T extends Record<string, CourseMaterials>>(
  builtin: T,
  file: CommunityMaterialsFile,
): { [K in keyof T]: CourseMaterials } {
  const merged = Object.fromEntries(
    Object.entries(builtin).map(([key, course]) => [
      key,
      {
        ...course,
        categories: course.categories.map((category) => ({
          ...category,
          resources: [...category.resources],
        })),
      },
    ]),
  ) as { [K in keyof T]: CourseMaterials };
  const seen = new Set<string>();
  for (const { submissionId, courseKey, category, resource } of file.entries) {
    if (seen.has(submissionId)) throw new Error('community-materials: 重复投稿 ' + submissionId);
    seen.add(submissionId);
    const target = Object.hasOwn(merged, courseKey)
      ? merged[courseKey].categories.find((item) => item.title === category)
      : undefined;
    if (!target) {
      throw new Error('community-materials: 未知课程或分类 ' + courseKey + ' / ' + category);
    }
    target.resources.push(resource);
  }
  return merged;
}
