import { MATERIAL_CDN_ORIGIN, type PayloadOf } from '@scswiki/shared';
import { builtinCourseMaterials } from '../../../../docs/.vitepress/materials';
import {
  mergeCommunityMaterials,
  type CommunityMaterialsFile,
} from '../../../../docs/.vitepress/community-materials';
import { checkExternalFile } from '../../../../scripts/check-materials';
import {
  MutationError,
  communityMaterials,
  approvedDate,
  type ApprovedSubmission,
  type RepoReader,
} from '../render';

export async function courseMaterial(
  s: ApprovedSubmission,
  p: PayloadOf<'course_material'>,
  repo: RepoReader,
) {
  const data: CommunityMaterialsFile = JSON.parse(
    (await repo.read(communityMaterials)) ?? '{"version":1,"entries":[]}',
  );
  const catalogue = mergeCommunityMaterials(builtinCourseMaterials, data);
  const category = catalogue[p.courseKey as keyof typeof catalogue]?.categories.find(
    (c) => c.title === p.category,
  );
  if (!category) throw new MutationError('validation_failed', 'course_category');
  if (
    data.entries.some((e) => e.submissionId === s.id) ||
    category.resources.some((r) => r.title === p.title)
  )
    throw new MutationError('target_exists');
  const suffix = p.semester
    ? `（${p.semester.replace('-Spring', ' 春').replace('-Fall', ' 秋')}）`
    : '';
  const permissionNote = {
    author: '由投稿人本人授权公开，经 SCSWiki 维护组核验。',
    group: '由项目组成员授权提交，经 SCSWiki 维护组核验后公开。',
    public_source: `依据公开来源“${p.rights.sourceName}”收录，经 SCSWiki 维护组核验。`,
  }[p.rights.basis];
  const files = p.files.map(({ attachmentId, title, role }) => {
    const a = s.attachments?.find((x) => x.id === attachmentId);
    if (!a?.publicKey) throw new MutationError('attachments_not_ready');
    const file = {
      title,
      href: `${MATERIAL_CDN_ORIGIN}/${a.publicKey}`,
      format: a.ext.toUpperCase(),
      role,
      size: Number(a.sizeBytes),
      sha256: a.sha256,
    };
    if (checkExternalFile(file, p.courseKey).length)
      throw new MutationError('validation_failed', 'material_file');
    return file;
  });
  data.entries.push({
    submissionId: s.id,
    courseKey: p.courseKey,
    category: p.category,
    resource: {
      title: p.title,
      description: p.description + suffix,
      status: '已授权公开',
      reviewedAt: approvedDate(s),
      permissionNote,
      files,
    },
  });
  return [{ path: communityMaterials, content: JSON.stringify(data) }];
}
