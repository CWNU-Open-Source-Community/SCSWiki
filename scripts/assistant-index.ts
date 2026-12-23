import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import matter from 'gray-matter';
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
  embeddingDimensions?: number;
  embeddingModel: string;
  chunkCount: number;
  chunks: EmbeddedAssistantChunk[];
};

export type BuildChunksOptions = {
  docsRoot?: string;
  targetChars?: number;
  maxChars?: number;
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

  if (!markdown) {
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

export function buildAssistantChunksForPage(
  page: AssistantPage,
  options: Pick<BuildChunksOptions, 'targetChars' | 'maxChars'> = {},
) {
  const targetChars = options.targetChars ?? defaultTargetChars;
  const maxChars = options.maxChars ?? defaultMaxChars;
  const sections = splitIntoSections(page.markdown);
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
      const id = crypto
        .createHash('sha1')
        .update(`${page.url}:${headingPath.join('/')}:${index}:${chunkText}`)
        .digest('hex')
        .slice(0, 16);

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

export async function buildAssistantChunks(options: BuildChunksOptions = {}) {
  const docsRoot = options.docsRoot ?? path.resolve('docs');
  const pages = await readAssistantPages(docsRoot);
  return pages
    .filter((page) => page.status === 'active')
    .flatMap((page) => buildAssistantChunksForPage(page, options));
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
