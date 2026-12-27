import { mdInline, pagePathOf, type PayloadOf } from '@scswiki/shared';
import matter from 'gray-matter';
import {
  MutationError,
  assertNewPage,
  addCode,
  communityPages,
  type ApprovedSubmission,
  type RepoReader,
} from '../render';
const sections = {
  study: '专业学习',
  development: '开发与工具',
  competitions: '学科竞赛',
  career: '升学就业',
  campus: '校园生活',
  research: '科研与项目',
};

export async function faqGuide(
  s: ApprovedSubmission,
  p: PayloadOf<'faq_guide'>,
  repo: RepoReader,
  path: string,
) {
  if (p.kind === 'faq') {
    const current = await repo.read(path);
    if (!current) throw new MutationError('base_conflict');
    const question = mdInline(p.question).replace(/[？?]+$/u, '') + '？';
    let max = 0;
    for (const m of current.matchAll(/^##\s+(?:(\d+)\.\s+)?(.+)$/gm)) {
      if (m[2].trim() === question) throw new MutationError('target_exists');
      max = Math.max(max, Number(m[1]) || 0);
    }
    const prefix = p.target === '/start/faq' ? `${max + 1}. ` : '';
    const sources = p.sources.map(({ name, url }) => `[${mdInline(name)}](${url})`);
    const footer = sources.length ? '\n\n来源：' + sources.join('、') : '';
    return [
      {
        path,
        content: `${current.trimEnd()}\n\n## ${prefix}${question}\n\n${p.answer}${footer}\n`,
      },
    ];
  }
  await assertNewPage(repo, path, p.slug);
  const url = pagePathOf(p);
  const pages: {
    version: number;
    pages: { submissionId: string; section: string; path: string; title: string }[];
  } = JSON.parse((await repo.read(communityPages)) ?? '{"version":1,"pages":[]}');
  if (pages.pages.some((x) => x.path === url || x.submissionId === s.id))
    throw new MutationError('target_exists');
  pages.pages.push({ submissionId: s.id, section: p.section, path: url, title: p.title });
  const content = matter.stringify(`\n<ContentMeta />\n\n# ${mdInline(p.title)}\n\n${p.body}\n`, {
    title: p.title,
    description: p.description,
    category: p.section,
    audience: p.audience,
    content_type: p.sourceType === 'official' ? 'official-source' : 'experience',
    status: 'active',
    maintainers: ['SCSWiki 维护组'],
    sources: p.sources,
  });
  return [
    { path, content },
    { path: communityPages, content: JSON.stringify(pages) },
    await addCode(repo, {
      code: 'P-' + url.slice(1).replaceAll('/', '-').toUpperCase(),
      title: p.title,
      path: url,
      breadcrumb: `SCSWiki ${sections[p.section]} → ${p.title}`,
    }),
  ];
}
