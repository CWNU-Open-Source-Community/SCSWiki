import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import matter from 'gray-matter';
import { courseMaterials, type CourseMaterials } from '../docs/.vitepress/materials';
import { type FrontMatter, validateFrontMatter } from './content-schema';

export type AssistantSource = {
  name: string;
  url: string;
};

export type AssistantPage = {
  file: string;
  url: string;
  title: string;
  description: string;
  category: FrontMatter['category'];
  content_type: FrontMatter['content_type'];
  status: FrontMatter['status'];
  sources: AssistantSource[];
  markdown: string;
};

export type AssistantChunk = Omit<AssistantPage, 'file' | 'markdown'> & {
  id: string;
  file: string;
  headingPath: string[];
  anchor?: string;
  text: string;
};

export type EmbeddedAssistantChunk = AssistantChunk & {
  embedding: number[];
};

export type AssistantIndex = {
  version: 1;
  createdAt: string;
  gitCommit?: string;
  embeddingDimensions?: number;
  embeddingModel: string;
  chunkCount: number;
  chunks: EmbeddedAssistantChunk[];
};

export type ElectiveCourseEntry = {
  number: number;
  name: string;
  code: string;
  credits: number | string;
  platform?: string;
  platformName?: string;
  school?: string;
  teacher?: string;
  description?: string;
  campus?: string;
  type?: string;
  url?: string;
};

export type ElectiveDataset = {
  term: string;
  sourceName?: string;
  sourceUrl?: string;
  attachmentName?: string;
  attachmentUrl?: string;
  localDownloadPath?: string;
  dataNotice?: string;
  courses: ElectiveCourseEntry[];
};

export type BuildChunksOptions = {
  docsRoot?: string;
  targetChars?: number;
  maxChars?: number;
  courseMaterialsData?: Record<string, CourseMaterials>;
  electiveJsonPaths?: string[];
};

type Section = {
  anchor?: string;
  headingDepth: number;
  headingPath: string[];
  text: string;
};

const defaultTargetChars = 600;
const defaultMaxChars = 850;
const defaultMinTrailingChars = 120;
const electiveSectionAnchor = '通识教育选修课';
const excludedMaterialSectionHeadings = new Set(['维护方式', '上传前检查']);
const defaultElectiveJsonFileNames = [
  'electives-2025-2026-2.json',
  'electives-2026-2027-1.json',
] as const;

const categoryLabels: Record<FrontMatter['category'], string> = {
  about: '关于本站',
  campus: '校园生活',
  career: '升学就业',
  competitions: '学科竞赛与活动',
  course: '课程与选课',
  development: '技术拓展',
  faq: '常见问题',
  materials: '课程资料',
  organization: '学院组织',
  party: '党团建设',
  research: '科研实践',
  services: '办事服务',
  sponsor: '赞助支持',
  start: '新生入学',
  study: '专业学习',
  teacher: '师资队伍',
};

const explicitAnchorPattern = /\s*\{#([^}]+)\}\s*$/;
const controlCharsPattern = /[\u0000-\u001f]/g;
const combiningMarksPattern = /[\u0300-\u036f]/g;
const specialSlugCharsPattern = /[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g;
const htmlWrapperTagNames = 'details|div|span|a|strong|figure|p';
const htmlWrapperTagPattern = new RegExp(
  `<\\/?(?:${htmlWrapperTagNames})(?=\\s|\\/?\\s*>)[^>]*>`,
  'gi',
);
const htmlIndentedLinePattern = new RegExp(
  `^\\s*<\\/?(?:${htmlWrapperTagNames})(?=\\s|\\/?\\s*>)`,
  'i',
);

export function pageUrlFromFile(file: string, docsRoot = path.resolve('docs')) {
  const relativePath = path.relative(docsRoot, file).split(path.sep).join('/');
  const withoutExtension = relativePath.replace(/\.md$/i, '');

  if (withoutExtension === 'index') {
    return '/';
  }

  if (withoutExtension.endsWith('/index')) {
    return `/${withoutExtension.slice(0, -'/index'.length)}/`;
  }

  return `/${withoutExtension}`;
}

export function slugifyHeading(text: string) {
  const explicitAnchor = explicitAnchorPattern.exec(text)?.[1]?.trim();

  if (explicitAnchor) {
    return explicitAnchor;
  }

  return cleanHeadingText(text)
    .normalize('NFKD')
    .replace(combiningMarksPattern, '')
    .replace(controlCharsPattern, '')
    .replace(specialSlugCharsPattern, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, '_$1')
    .toLowerCase();
}

export function cleanAssistantMarkdown(markdown: string) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const segments = splitCodeFenceSegments(normalized);
  const cleaned = segments
    .map((segment) => (segment.isCode ? segment.content : cleanMarkdownSegment(segment.content)))
    .join('\n');

  return normalizeWhitespace(cleaned);
}

export function parseAssistantMarkdown(raw: string, file: string, docsRoot = path.resolve('docs')) {
  const parsed = matter(raw);

  if (parsed.data.meta_exempt === true) {
    return null;
  }

  const validation = validateFrontMatter(parsed.data);

  if (!validation.success) {
    const issues = validation.error.issues
      .map((issue) => `${issue.path.join('.') || 'frontmatter'}: ${issue.message}`)
      .join('; ');
    throw new Error(`${path.relative(process.cwd(), file)} has invalid front matter: ${issues}`);
  }

  const frontMatter = validation.data;
  const markdown = cleanAssistantMarkdown(parsed.content);

  if (!markdown && frontMatter.status !== 'needs-review') {
    return null;
  }

  return {
    file,
    url: pageUrlFromFile(file, docsRoot),
    title: frontMatter.title,
    description: frontMatter.description,
    category: frontMatter.category,
    content_type: frontMatter.content_type,
    status: frontMatter.status,
    sources: frontMatter.sources,
    markdown,
  } satisfies AssistantPage;
}

export async function findAssistantMarkdownFiles(docsRoot = path.resolve('docs')) {
  return fg('**/*.md', {
    absolute: true,
    cwd: docsRoot,
    ignore: ['.vitepress/**', '404.md'],
  });
}

export async function readAssistantPages(docsRoot = path.resolve('docs')) {
  const files = await findAssistantMarkdownFiles(docsRoot);
  const pages: AssistantPage[] = [];

  for (const file of files) {
    const raw = await fs.readFile(file, 'utf8');
    const page = parseAssistantMarkdown(raw, file, docsRoot);

    if (page) {
      pages.push(page);
    }
  }

  return pages;
}

export function buildNeedsReviewDiscoveryChunk(
  page: AssistantPage,
  options: Pick<BuildChunksOptions, 'maxChars'> = {},
): AssistantChunk {
  const maxChars = Math.max(120, options.maxChars ?? defaultMaxChars);
  const cleanTitle = cleanInlineMetadataText(page.title);
  const cleanDescription = cleanInlineMetadataText(page.description);
  const categoryLabel = categoryLabels[page.category] ?? page.category;
  const headingPath = [cleanTitle];
  const lines = [
    cleanTitle,
    `页面链接：${page.url}`,
    `所属栏目：${categoryLabel}（${page.category}）`,
    `页面简介：${cleanDescription}`,
    `页面状态：待核验（needs-review）`,
    `收录说明：该页面已收录于 SCSWiki，但当前状态为“待核验”，暂不索引未核验正文细节；建议访问 ${page.url} 查看页面，并结合主办方、教务处或学院公开正式渠道确认最新报名、时间与规则。`,
  ];
  let chunkText = lines.join('\n').trim();

  if (chunkText.length > maxChars) {
    chunkText = chunkText.slice(0, maxChars).trimEnd();
  }

  return {
    id: createChunkId(`${page.url}:discovery:${headingPath.join('/')}:0:${chunkText}`),
    file: page.file,
    url: page.url,
    title: cleanTitle,
    description: cleanDescription,
    category: page.category,
    content_type: page.content_type,
    status: 'needs-review',
    sources: page.sources,
    headingPath,
    text: chunkText,
  };
}

export function buildAssistantChunksForPage(
  page: AssistantPage,
  options: Pick<BuildChunksOptions, 'targetChars' | 'maxChars'> = {},
) {
  if (page.status === 'needs-review') {
    return [buildNeedsReviewDiscoveryChunk(page, options)];
  }

  const targetChars = options.targetChars ?? defaultTargetChars;
  const maxChars = options.maxChars ?? defaultMaxChars;
  const isMaterialDetailPage = isCourseMaterialDetailPage(page);
  const sections = splitIntoSections(page.markdown).filter(
    (section) =>
      !(
        isMaterialDetailPage &&
        section.headingPath.some((heading) => excludedMaterialSectionHeadings.has(heading))
      ),
  );
  const chunks: AssistantChunk[] = [];

  sections.forEach((section) => {
    const headingPath = section.headingPath.length > 0 ? section.headingPath : [page.title];
    const titleParts = headingPath[0] === page.title ? headingPath : [page.title, ...headingPath];
    const contextTitle = titleParts.filter(Boolean).join(' / ');
    const prefixLength = contextTitle.length + 1;
    const bodyMaxChars = maxChars > prefixLength + 40 ? maxChars - prefixLength : maxChars;
    const bodyTargetChars = Math.min(targetChars, bodyMaxChars);
    const isPageRootOnly =
      section.headingPath.length === 0 ||
      (section.headingDepth === 1 &&
        section.headingPath.length === 1 &&
        section.headingPath[0] === page.title);
    const anchor = isPageRootOnly ? undefined : section.anchor || undefined;

    splitText(section.text, bodyTargetChars, bodyMaxChars).forEach((text, index) => {
      if (!hasMeaningfulContent(text)) {
        return;
      }

      const chunkText = `${contextTitle}\n${text}`.trim();
      const id = createChunkId(`${page.url}:${headingPath.join('/')}:${index}:${chunkText}`);

      chunks.push({
        id,
        file: page.file,
        url: page.url,
        ...(anchor ? { anchor } : {}),
        title: page.title,
        description: page.description,
        category: page.category,
        content_type: page.content_type,
        status: page.status,
        sources: page.sources,
        headingPath,
        text: chunkText,
      });
    });
  });

  return chunks;
}

export function buildCourseMaterialChunks(
  materialsMap: Record<string, CourseMaterials>,
  pagesByUrl: ReadonlyMap<string, AssistantPage>,
  options: Pick<BuildChunksOptions, 'docsRoot' | 'targetChars' | 'maxChars'> = {},
): AssistantChunk[] {
  const docsRoot = options.docsRoot ?? path.resolve('docs');
  const targetChars = options.targetChars ?? defaultTargetChars;
  const maxChars = options.maxChars ?? defaultMaxChars;
  const chunks: AssistantChunk[] = [];

  for (const [courseKey, course] of Object.entries(materialsMap)) {
    const pageUrl = `/materials/${courseKey}`;
    const matchedPage = pagesByUrl.get(pageUrl);
    const pageTitle = cleanInlineMetadataText(matchedPage?.title ?? `${course.title}资料`);
    const pageDescription = cleanInlineMetadataText(
      matchedPage?.description ?? `${course.title}课程相关学习资料整理`,
    );
    const pageFile = matchedPage?.file ?? path.join(docsRoot, 'materials', `${courseKey}.md`);
    const contentType = matchedPage?.content_type ?? 'experience';
    const status = matchedPage?.status === 'needs-review' ? 'needs-review' : 'active';
    const sources = matchedPage?.sources ?? [];

    const nonEmptyCategories = course.categories.filter(
      (category) => category.resources.length > 0,
    );
    const emptyCategories = course.categories.filter((category) => category.resources.length === 0);
    const emptyCategoriesNote =
      emptyCategories.length > 0
        ? `暂未收录分类：${emptyCategories
            .map(
              (category) =>
                `${cleanInlineMetadataText(category.title)}（${cleanInlineMetadataText(
                  category.description,
                ).replace(/。$/, '')}）暂未收录`,
            )
            .join('；')}。`
        : '';

    const fullCourseHeadingPath = [pageTitle, '资料清单'];
    const fullCourseContextTitle = fullCourseHeadingPath.join(' / ');
    const fullCourseLines: string[] = [
      `课程名称：${cleanInlineMetadataText(course.title)}（课程资料页：${pageUrl}）`,
    ];

    for (const category of nonEmptyCategories) {
      fullCourseLines.push(
        `分类：${cleanInlineMetadataText(category.title)}（${cleanInlineMetadataText(category.description)}）`,
      );
      fullCourseLines.push(...formatMaterialCategoryResourceLines(category));
    }

    if (emptyCategoriesNote) {
      fullCourseLines.push(emptyCategoriesNote);
    }

    const fullCourseCandidate = `${fullCourseContextTitle}\n${fullCourseLines.join('\n')}`.trim();

    if (fullCourseCandidate.length <= maxChars) {
      chunks.push({
        id: createChunkId(
          `${pageUrl}:materials:${fullCourseHeadingPath.join('/')}:0:${fullCourseCandidate}`,
        ),
        file: pageFile,
        url: pageUrl,
        title: pageTitle,
        description: pageDescription,
        category: 'materials',
        content_type: contentType,
        status,
        sources,
        headingPath: fullCourseHeadingPath,
        text: fullCourseCandidate,
      });
      continue;
    }

    nonEmptyCategories.forEach((category, categoryIndex) => {
      const categoryTitle = cleanInlineMetadataText(category.title);
      const categoryDescription = cleanInlineMetadataText(category.description);
      const headingPath = [pageTitle, categoryTitle];
      const contextTitle = headingPath.join(' / ');
      const headerBlock = [
        `课程名称：${cleanInlineMetadataText(course.title)}（课程资料页：${pageUrl}）`,
        `分类：${categoryTitle}（${categoryDescription}）`,
      ].join('\n');
      const prefix = `${contextTitle}\n${headerBlock}\n`;
      const bodyMaxChars = Math.max(120, maxChars - prefix.length);
      const bodyTargetChars = Math.min(targetChars, bodyMaxChars);
      const resourceLines = formatMaterialCategoryResourceLines(category);

      if (categoryIndex === 0 && emptyCategoriesNote) {
        resourceLines.push(emptyCategoriesNote);
      }

      const bodyText = resourceLines.join('\n');

      splitText(bodyText, bodyTargetChars, bodyMaxChars).forEach((piece, splitIndex) => {
        if (!hasMeaningfulContent(piece)) {
          return;
        }

        const chunkText = `${prefix}${piece}`.trim();
        const safeText = chunkText.length <= maxChars ? chunkText : chunkText.slice(0, maxChars);

        chunks.push({
          id: createChunkId(
            `${pageUrl}:materials:${headingPath.join('/')}:${splitIndex}:${safeText}`,
          ),
          file: pageFile,
          url: pageUrl,
          title: pageTitle,
          description: pageDescription,
          category: 'materials',
          content_type: contentType,
          status,
          sources,
          headingPath,
          text: safeText,
        });
      });
    });
  }

  return chunks;
}

export async function buildElectiveCourseChunks(
  jsonPaths: string[],
  pagesByUrl: ReadonlyMap<string, AssistantPage>,
  options: Pick<BuildChunksOptions, 'docsRoot' | 'targetChars' | 'maxChars'> = {},
): Promise<AssistantChunk[]> {
  const docsRoot = options.docsRoot ?? path.resolve('docs');
  const targetChars = options.targetChars ?? defaultTargetChars;
  const maxChars = options.maxChars ?? defaultMaxChars;
  const pageUrl = '/course/xk';
  const matchedPage = pagesByUrl.get(pageUrl);
  const pageTitle = cleanInlineMetadataText(matchedPage?.title ?? '选课制度');
  const pageDescription = cleanInlineMetadataText(
    matchedPage?.description ??
      '根据教务处公开通知整理选课入口、时间安排、注意事项和通识教育选修课开课信息',
  );
  const chunks: AssistantChunk[] = [];

  for (const jsonPath of jsonPaths) {
    if (!existsSync(jsonPath)) {
      continue;
    }

    const raw = await fs.readFile(jsonPath, 'utf8');
    const dataset = JSON.parse(raw) as ElectiveDataset;

    if (!dataset || !Array.isArray(dataset.courses) || dataset.courses.length === 0) {
      continue;
    }

    const term = cleanInlineMetadataText(dataset.term);
    const sources = buildElectiveSources(dataset, matchedPage?.sources ?? []);
    const headingPath = [pageTitle, '通识教育选修课', `${term}开课清单`];
    const contextTitle = headingPath.join(' / ');
    const headerLines = [
      `学期：${term}｜选课批次：第二批 通识教育课程（通识教育选修课 / 公共选修课）｜页面：${pageUrl}#${electiveSectionAnchor}`,
    ];

    if (dataset.localDownloadPath?.trim()) {
      headerLines.push(`原表下载：${dataset.localDownloadPath.trim()}`);
    }

    const prefix = `${contextTitle}\n${headerLines.join('\n')}\n`;
    const bodyMaxChars = Math.max(140, maxChars - prefix.length);
    const bodyTargetChars = Math.min(targetChars, bodyMaxChars);
    const courseLines: string[] = [];

    if (dataset.dataNotice?.trim()) {
      courseLines.push(`数据说明：${cleanInlineMetadataText(dataset.dataNotice)}`);
    }

    for (const course of dataset.courses) {
      courseLines.push(formatElectiveCourseLine(course));
    }

    splitText(courseLines.join('\n'), bodyTargetChars, bodyMaxChars).forEach(
      (piece, splitIndex) => {
        if (!hasMeaningfulContent(piece)) {
          return;
        }

        const chunkText = `${prefix}${piece}`.trim();
        const safeText = chunkText.length <= maxChars ? chunkText : chunkText.slice(0, maxChars);

        chunks.push({
          id: createChunkId(
            `${pageUrl}:electives:${term}:${headingPath.join('/')}:${splitIndex}:${safeText}`,
          ),
          file: matchedPage?.file ?? path.join(docsRoot, 'course', 'xk.md'),
          url: pageUrl,
          anchor: electiveSectionAnchor,
          title: pageTitle,
          description: pageDescription,
          category: 'course',
          content_type: matchedPage?.content_type ?? 'official-source',
          status: 'active',
          sources,
          headingPath,
          text: safeText,
        });
      },
    );
  }

  return chunks;
}

export async function buildAssistantChunks(options: BuildChunksOptions = {}) {
  const docsRoot = options.docsRoot ?? path.resolve('docs');
  const pages = await readAssistantPages(docsRoot);
  const pagesByUrl = new Map(pages.map((page) => [page.url, page]));

  const pageChunks = pages
    .filter((page) => page.status === 'active' || page.status === 'needs-review')
    .flatMap((page) => buildAssistantChunksForPage(page, options));

  const shouldIncludeCourseMaterials =
    options.courseMaterialsData !== undefined ||
    existsSync(path.join(docsRoot, '.vitepress', 'materials.ts'));
  const materialChunks = shouldIncludeCourseMaterials
    ? buildCourseMaterialChunks(options.courseMaterialsData ?? courseMaterials, pagesByUrl, {
        docsRoot,
        maxChars: options.maxChars,
        targetChars: options.targetChars,
      })
    : [];

  const electivePaths =
    options.electiveJsonPaths ??
    defaultElectiveJsonFileNames
      .map((name) => path.join(docsRoot, '.vitepress', 'data', name))
      .filter((candidate) => existsSync(candidate));
  const electiveChunks =
    electivePaths.length > 0
      ? await buildElectiveCourseChunks(electivePaths, pagesByUrl, {
          docsRoot,
          maxChars: options.maxChars,
          targetChars: options.targetChars,
        })
      : [];

  return [...pageChunks, ...materialChunks, ...electiveChunks];
}

function isCourseMaterialDetailPage(page: Pick<AssistantPage, 'category' | 'url'>) {
  return (
    page.category === 'materials' &&
    page.url.startsWith('/materials/') &&
    page.url !== '/materials/'
  );
}

function formatMaterialCategoryResourceLines(
  category: CourseMaterials['categories'][number],
): string[] {
  const lines: string[] = [];

  for (const resource of category.resources) {
    const resourceTitle = cleanInlineMetadataText(resource.title);
    const resourceDesc = cleanInlineMetadataText(resource.description);
    const resourceStatus = cleanInlineMetadataText(resource.status);
    const showDescription =
      Boolean(resourceDesc) &&
      resourceDesc !== resourceTitle &&
      resourceDesc !== `${resourceTitle}。`;
    const descSuffix = showDescription ? `；说明：${resourceDesc}` : '';
    const fileParts = resource.files.map((file) => {
      const fileTitle = cleanInlineMetadataText(file.title);
      const format = cleanInlineMetadataText(file.format);
      const role = file.role ? cleanInlineMetadataText(file.role) : '';
      const meta = [format ? `格式：${format}` : '', role ? `角色：${role}` : '']
        .filter(Boolean)
        .join('，');
      const href = file.href.trim();
      // A file that is approved but not yet public has no address: name it without an empty link.
      return `${href ? `[${fileTitle}](${href})` : fileTitle}${meta ? `（${meta}）` : ''}`;
    });

    lines.push(
      `- 资料组：${resourceTitle}（${resourceStatus}）${descSuffix}；文件：${fileParts.join('、')}`,
    );
  }

  return lines;
}

function formatElectiveCourseLine(course: ElectiveCourseEntry) {
  const name = cleanInlineMetadataText(course.name);
  const code = cleanInlineMetadataText(String(course.code ?? ''));
  const credits = cleanInlineMetadataText(String(course.credits ?? ''));
  const type = course.type ? cleanInlineMetadataText(course.type) : '';
  const campus = course.campus ? cleanInlineMetadataText(course.campus) : '';
  const teacher = course.teacher ? cleanInlineMetadataText(course.teacher) : '';
  const school = course.school ? cleanInlineMetadataText(course.school) : '';
  const platform = course.platform ? cleanInlineMetadataText(course.platform) : '';
  const platformName =
    course.platformName && cleanInlineMetadataText(course.platformName) !== name
      ? cleanInlineMetadataText(course.platformName)
      : '';

  const details = [
    code ? `代码：${code}` : '',
    credits ? `${credits}学分` : '',
    [type, campus && campus !== `${type}课程` ? campus : ''].filter(Boolean).join('/'),
    teacher ? `教师：${teacher}` : '',
    school ? `开课学校：${school}` : '',
    platform ? `平台：${platform}` : '',
    platformName ? `平台课程名：${platformName}` : '',
  ].filter(Boolean);

  return `- 《${name}》（${details.join('，')}）`;
}

function buildElectiveSources(
  dataset: ElectiveDataset,
  fallbackSources: AssistantSource[],
): AssistantSource[] {
  const sources: AssistantSource[] = [];
  const seen = new Set<string>();

  const addSource = (name?: string, url?: string) => {
    const trimmedName = name?.trim() ?? '';
    const trimmedUrl = url?.trim() ?? '';

    if (!trimmedName || !/^https?:\/\//i.test(trimmedUrl) || seen.has(trimmedUrl)) {
      return;
    }

    seen.add(trimmedUrl);
    sources.push({ name: trimmedName, url: trimmedUrl });
  };

  addSource(dataset.sourceName, dataset.sourceUrl);
  addSource(dataset.attachmentName, dataset.attachmentUrl);

  for (const source of fallbackSources) {
    addSource(source.name, source.url);
  }

  return sources;
}

function cleanInlineMetadataText(value: string) {
  return value
    .replace(htmlWrapperTagPattern, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(controlCharsPattern, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function createChunkId(seed: string) {
  return crypto.createHash('sha1').update(seed).digest('hex').slice(0, 16);
}

function splitCodeFenceSegments(markdown: string) {
  const lines = markdown.split('\n');
  const segments: Array<{ content: string; isCode: boolean }> = [];
  let buffer: string[] = [];
  let inCodeFence = false;
  let fenceChar = '';
  let fenceLength = 0;

  const flush = (isCode: boolean) => {
    if (buffer.length > 0) {
      segments.push({ content: buffer.join('\n'), isCode });
      buffer = [];
    }
  };

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);

    if (fenceMatch) {
      const marker = fenceMatch[1];

      if (!inCodeFence) {
        flush(false);
        inCodeFence = true;
        fenceChar = marker[0];
        fenceLength = marker.length;
        buffer.push(line);
        continue;
      }

      if (
        marker[0] === fenceChar &&
        marker.length >= fenceLength &&
        /^\s*(`{3,}|~{3,})\s*$/.test(line)
      ) {
        buffer.push(line);
        flush(true);
        inCodeFence = false;
        continue;
      }
    }

    buffer.push(line);
  }

  flush(inCodeFence);
  return segments;
}

function cleanMarkdownSegment(segment: string) {
  const withoutCommentsAndBlocks = segment
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*<ContentMeta\s*\/>\s*$/gim, '')
    .replace(/^\s*<\/?(?:[A-Z][\w.-]*|template)(?:\s+[^>]*)?\/?>\s*$/gm, '')
    .replace(/<img\b[^>]*\/?>/gi, '')
    .replace(
      /<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>(?:[ \t]*\n[ \t]*\n?)?/gi,
      (_match, rawTitle: string) => {
        const title = rawTitle.replace(htmlWrapperTagPattern, '').replace(/\s+/g, ' ').trim();

        if (!title) {
          return '';
        }

        const label = /[：:]$/.test(title) ? title : `${title}：`;
        return `${label}\n`;
      },
    )
    .replace(/^\s*:{3,}.*$/gm, '');

  return withoutCommentsAndBlocks
    .split('\n')
    .map((line) => {
      const startsWithHtmlTag = htmlIndentedLinePattern.test(line);
      let cleanedLine = line.replace(htmlWrapperTagPattern, '');

      if (startsWithHtmlTag) {
        cleanedLine = cleanedLine.trim();
      } else {
        cleanedLine = cleanedLine.trimEnd();
      }

      return compactMarkdownTableLine(cleanedLine);
    })
    .join('\n');
}

function compactMarkdownTableLine(line: string) {
  const trimmed = line.trim();

  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.length < 2) {
    return line;
  }

  const cells = trimmed
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/[ \t]{2,}/g, ' '));
  const isSeparatorRow =
    cells.length > 0 &&
    cells.every((cell) => /^:?-{2,}:?$/.test(cell)) &&
    cells.some((cell) => cell.includes('--'));

  if (isSeparatorRow) {
    return `| ${cells.map(() => '---').join(' | ')} |`;
  }

  return `| ${cells.join(' | ')} |`;
}

function splitIntoSections(markdown: string) {
  const lines = markdown.split('\n');
  const sections: Section[] = [];
  const headingStack: string[] = [];
  const seenAnchors = new Set<string>();
  let inCodeFence = false;
  let fenceChar = '';
  let fenceLength = 0;
  let hasAnyHeading = false;
  let current: Section = { headingDepth: 0, headingPath: [], text: '' };

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);

    if (fenceMatch) {
      const marker = fenceMatch[1];

      if (!inCodeFence) {
        inCodeFence = true;
        fenceChar = marker[0];
        fenceLength = marker.length;
      } else if (
        marker[0] === fenceChar &&
        marker.length >= fenceLength &&
        /^\s*(`{3,}|~{3,})\s*$/.test(line)
      ) {
        inCodeFence = false;
      }

      current.text += `${current.text ? '\n' : ''}${line}`;
      continue;
    }

    if (!inCodeFence) {
      const heading = /^(#{1,3})\s+(.+?)\s*$/.exec(line);

      if (heading) {
        hasAnyHeading = true;
        pushSection(sections, current);
        const depth = heading[1].length;
        const rawHeading = heading[2];
        const cleanedHeading = cleanHeadingText(rawHeading);
        headingStack[depth - 1] = cleanedHeading;
        headingStack.length = depth;
        const anchor = deduplicateAnchor(slugifyHeading(rawHeading), seenAnchors);
        current = {
          anchor,
          headingDepth: depth,
          headingPath: headingStack.filter(Boolean),
          text: '',
        };
        continue;
      }

      const subHeading = /^#{4,6}\s+(.+?)\s*$/.exec(line);
      if (subHeading) {
        deduplicateAnchor(slugifyHeading(subHeading[1]), seenAnchors);
      }
    }

    current.text += `${current.text ? '\n' : ''}${line}`;
  }

  pushSection(sections, current);

  if (sections.length === 0 && !hasAnyHeading) {
    const fallback = normalizeWhitespace(markdown);
    if (hasMeaningfulContent(fallback)) {
      return [{ headingDepth: 0, headingPath: [], text: fallback }];
    }
  }

  return sections;
}

function deduplicateAnchor(baseSlug: string, seenAnchors: Set<string>) {
  if (!baseSlug) {
    return undefined;
  }

  let candidate = baseSlug;
  let suffix = 1;

  while (seenAnchors.has(candidate)) {
    candidate = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  seenAnchors.add(candidate);
  return candidate;
}

function pushSection(sections: Section[], section: Section) {
  const text = normalizeWhitespace(section.text);

  if (hasMeaningfulContent(text)) {
    sections.push({
      anchor: section.anchor,
      headingDepth: section.headingDepth,
      headingPath: section.headingPath,
      text,
    });
  }
}

function cleanHeadingText(text: string) {
  return text
    .replace(explicitAnchorPattern, '')
    .replace(/\[(.*?)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/(^|[^\w])\*([^*]+)\*(?=[^\w]|$)/g, '$1$2')
    .replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1$2')
    .trim();
}

function hasMeaningfulContent(text: string) {
  return /[\p{L}\p{N}]/u.test(text);
}

function normalizeWhitespace(text: string) {
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitText(text: string, targetChars: number, maxChars: number) {
  const safeMax = Math.max(1, maxChars);
  const safeTarget = Math.min(Math.max(1, targetChars), safeMax);
  const minTrailingChars = Math.min(
    defaultMinTrailingChars,
    Math.max(20, Math.floor(safeTarget / 3)),
  );

  if (text.length <= safeMax) {
    return [text];
  }

  const chunks: string[] = [];
  const paragraphs = text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => hasMeaningfulContent(paragraph));
  let current = '';

  for (const paragraph of paragraphs) {
    if (paragraph.length > safeMax) {
      let targetParagraph = paragraph;

      if (current) {
        if (current.length < minTrailingChars && isLeadInLine(current)) {
          targetParagraph = `${current}\n\n${paragraph}`;
          current = '';
        } else {
          pushOrMergeChunk(chunks, current, minTrailingChars, safeMax, '\n\n');
          current = '';
        }
      }

      chunks.push(...splitLongParagraph(targetParagraph, safeTarget, safeMax, minTrailingChars));
      continue;
    }

    if (!current) {
      current = paragraph;
      continue;
    }

    const next = `${current}\n\n${paragraph}`;

    if (next.length > safeMax || current.length >= safeTarget) {
      chunks.push(current);
      current = paragraph;
    } else {
      current = next;
    }
  }

  if (current) {
    chunks.push(current);
  }

  mergeTrailingTinyChunks(chunks, minTrailingChars, safeMax, '\n\n');

  return chunks.length > 0 ? chunks : hardSplit(text, safeMax);
}

function isLeadInLine(text: string) {
  return /^#{4,6}\s+/.test(text) || /[：:]$/.test(text);
}

function pushOrMergeChunk(
  chunks: string[],
  piece: string,
  minTrailingChars: number,
  maxChars: number,
  joiner: string,
) {
  if (piece.length < minTrailingChars && chunks.length > 0) {
    const merged = `${chunks[chunks.length - 1]}${joiner}${piece}`;
    if (merged.length <= maxChars) {
      chunks[chunks.length - 1] = merged;
      return;
    }
  }

  chunks.push(piece);
}

function mergeTrailingTinyChunks(
  chunks: string[],
  minTrailingChars: number,
  maxChars: number,
  joiner: string,
) {
  while (chunks.length >= 2) {
    const last = chunks[chunks.length - 1];
    const prev = chunks[chunks.length - 2];

    if (last.length >= minTrailingChars) {
      break;
    }

    const merged = `${prev}${joiner}${last}`;

    if (merged.length <= maxChars) {
      chunks.splice(chunks.length - 2, 2, merged);
    } else {
      break;
    }
  }
}

function splitLongParagraph(
  paragraph: string,
  targetChars: number,
  maxChars: number,
  minTrailingChars: number,
) {
  if (paragraph.includes('\n')) {
    const lines = paragraph
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);
    const chunks: string[] = [];
    let current = '';

    for (const line of lines) {
      if (line.length > maxChars) {
        if (current) {
          pushOrMergeChunk(chunks, current, minTrailingChars, maxChars, '\n');
          current = '';
        }

        chunks.push(...splitLongLine(line, targetChars, maxChars, minTrailingChars));
        continue;
      }

      if (!current) {
        current = line;
        continue;
      }

      const next = `${current}\n${line}`;

      if (next.length > maxChars || current.length >= targetChars) {
        chunks.push(current);
        current = line;
      } else {
        current = next;
      }
    }

    if (current) {
      chunks.push(current);
    }

    mergeTrailingTinyChunks(chunks, minTrailingChars, maxChars, '\n');

    if (chunks.every((chunk) => chunk.length <= maxChars) && chunks.length > 0) {
      return chunks;
    }
  }

  return splitLongLine(paragraph, targetChars, maxChars, minTrailingChars);
}

function splitLongLine(
  line: string,
  targetChars: number,
  maxChars: number,
  minTrailingChars: number,
) {
  const chunks: string[] = [];
  const sentences = line
    .split(/(?<=[。！？!?；;])\s*|(?<=\.)\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  let current = '';

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current) {
        pushOrMergeChunk(chunks, current, minTrailingChars, maxChars, '');
        current = '';
      }

      chunks.push(...hardSplit(sentence, maxChars));
      continue;
    }

    if (!current) {
      current = sentence;
      continue;
    }

    const joiner = /[a-zA-Z0-9.!?]$/.test(current) ? ' ' : '';
    const next = `${current}${joiner}${sentence}`;

    if (next.length > maxChars || current.length >= targetChars) {
      chunks.push(current);
      current = sentence;
    } else {
      current = next;
    }
  }

  if (current) {
    chunks.push(current);
  }

  mergeTrailingTinyChunks(chunks, minTrailingChars, maxChars, '');

  if (chunks.some((chunk) => chunk.length > maxChars)) {
    return hardSplit(line, maxChars);
  }

  return chunks.length > 0 ? chunks : hardSplit(line, maxChars);
}

function hardSplit(text: string, maxChars: number) {
  const chunks: string[] = [];

  for (let index = 0; index < text.length; index += maxChars) {
    chunks.push(text.slice(index, index + maxChars));
  }

  return chunks;
}
