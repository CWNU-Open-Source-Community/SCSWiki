import {
  ROUTES,
  catalogCoursesResponseSchema,
  checkCommunityMarkdown,
  payloadSchemaByType,
  uploadPolicy,
  type SubmissionPayload,
  type SubmissionType,
} from '@scswiki/shared';
import type { ZodIssue } from 'zod';
import { eventSchema } from '../../../../docs/.vitepress/event-schema';
import { CliError, type Api } from './api';
import { localPaths, openFile } from './files';

export type Warning = { code: string; message: string };
type Issue = Warning & { path: string };
type Validation = {
  ok: boolean;
  issues: Issue[];
  warnings: Warning[];
  pendingServerChecks: string[];
};

function describe(issue: ZodIssue) {
  if (issue.code === 'custom') return issue.message;
  if (issue.code === 'too_small') return `长度或数量不能少于 ${issue.minimum}。`;
  if (issue.code === 'too_big') return `长度或数量不能超过 ${issue.maximum}。`;
  if (issue.code === 'unrecognized_keys') return '包含不支持的字段。';
  if (issue.code === 'invalid_type' && issue.received === 'undefined') return '请填写此字段。';
  return '字段格式或取值不正确。';
}

const warningText = {
  filler_phrase: '请删去空泛的开场、总结和套话。',
  placeholder_text: '检查占位文字和示例链接，替换为真实内容。',
  unsourced_claim: '时间、费用、分数和政策等信息应提供来源，或在对应段落标明“待核验”。',
  official_but_unverified: '正文写有“待核验”，请核实是否能标注为官方来源。',
  source_is_homepage: '来源链接指向网站首页，请改为通知或资料的具体页面。',
  large_rewrite: '改动超过原文的六成，请确认是否需要改写这么多内容。',
  pending_update: '已有通过审核的改动尚未合入源文件，投稿可能需要合并。',
};

function writingChecks(p: SubmissionPayload, warn: (code: keyof typeof warningText) => void) {
  const urls: string[] = [];
  const text: string[] = [];
  switch (p.type) {
    case 'event_entry':
      text.push(p.title, p.description, p.body, p.event.schedule, ...p.references);
      urls.push(...p.sourceUrls);
      if (p.event.officialUrl) urls.push(p.event.officialUrl);
      break;
    case 'faq_guide':
      if (p.kind === 'faq') text.push(p.question, p.answer);
      else text.push(p.title, p.description, p.body);
      urls.push(...p.sources.map((s) => s.url));
      if (p.sourceType === 'official' && text.some((v) => v.includes('待核验')))
        warn('official_but_unverified');
      break;
    case 'course_material':
      text.push(p.title, p.description, p.rights.statement, ...p.files.map((f) => f.title));
      if (p.rights.sourceUrl) urls.push(p.rights.sourceUrl);
      break;
    case 'page_revision':
      text.push(p.proposedBody, p.summary, p.reason);
      urls.push(...p.sourceUrls);
      break;
    case 'quick_fix':
      text.push(p.comment, p.replacement ?? '');
      if (p.referenceUrl) urls.push(p.referenceUrl);
      break;
  }
  const all = JSON.stringify(p);
  if (
    /综上所述|值得注意的是|总而言之|希望对你有帮助|希望能帮到你|作为一个\s*AI|让我们一起|众所周知|不难发现/i.test(
      all,
    )
  )
    warn('filler_phrase');
  if (/TODO|XXX|lorem|此处填写|待补充|example\.com/i.test(all)) warn('placeholder_text');
  if (urls.some((url) => new URL(url).pathname === '/')) warn('source_is_homepage');
  const claim =
    /规定|必须|截止|学分|奖学金|(?:19|20)\d\d[-/.年]|\d{1,2}\s*月|\d{1,2}[-/]\d{1,2}|\d\s*(?:元|块|分|%|％|日|号|年)|[￥¥$]\s*\d/;
  if (
    !urls.length &&
    text
      .join('\n\n')
      .split(/\r?\n\s*\r?\n/)
      .some((para) => !para.includes('待核验') && claim.test(para))
  ) {
    warn('unsourced_claim');
  }
}

function largeRewrite(before: string, after: string) {
  const a = before.split('\n'),
    b = after.split('\n');
  // Count each unchanged line at most once. Inserting a paragraph near the top
  // must not make the rest of a long page look rewritten.
  const remaining = new Map<string, number>();
  for (const line of a) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  let same = 0;
  for (const line of b) {
    const count = remaining.get(line);
    if (count) {
      remaining.set(line, count - 1);
      same += 1;
    }
  }
  return same < Math.max(a.length, b.length) * 0.4;
}

// Same anchor rules as scripts/assistant-index.ts and the server's base-state.ts.
// Those modules also load the site's index and server-side Git helpers.
function headingId(text: string) {
  const explicit = /\s*\{#([^}]+)\}\s*$/.exec(text)?.[1]?.trim();
  return (
    explicit ||
    text
      .replace(/\[(.*?)\]\([^)]*\)/g, '$1')
      .replace(/\x60([^\x60]+)\x60/g, '$1')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/~~(.*?)~~/g, '$1')
      .replace(/(^|[^\w])\*([^*]+)\*(?=[^\w]|$)/g, '$1$2')
      .replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1$2')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f\u0000-\u001f]/g, '')
      .replace(/[\s~\x60!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/^(\d)/, '_$1')
      .toLowerCase()
  );
}

function uniqueQuote(body: string, quote: string, anchor?: string) {
  let start = 0,
    end = body.length;
  if (anchor) {
    let level = 0,
      fence = '';
    for (const line of body.matchAll(/^.*$/gm)) {
      const marker = /^ {0,3}(~{3,}|\x60{3,})/.exec(line[0])?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = '';
        continue;
      }
      const heading = !fence && /^ {0,3}(#{1,6})\s+(.+)/.exec(line[0]);
      if (!heading) continue;
      if (level && heading[1].length <= level) {
        end = line.index;
        break;
      }
      if (!level && headingId(heading[2]) === anchor.replace(/^#/, '')) {
        start = line.index;
        level = heading[1].length;
      }
    }
    if (!level) return -1;
  }
  const section = body.slice(start, end);
  const position = section.indexOf(quote);
  return position >= 0 && section.lastIndexOf(quote) === position ? start + position : -1;
}

export async function validate(
  api: Api,
  type: SubmissionType,
  payload: unknown,
): Promise<Validation> {
  const issues: Issue[] = [],
    warnings: Warning[] = [];
  const result = () => ({
    ok: !issues.length,
    issues,
    warnings,
    pendingServerChecks: ['完整页面渲染', '链接目标是否有效', '与其他投稿是否冲突'],
  });
  const issue = (code: string, path: string, message: string) =>
    issues.push({ code, path, message });
  const warn = (code: keyof typeof warningText) =>
    warnings.push({ code, message: warningText[code] });
  function zodIssues(list: ZodIssue[], base: string[]) {
    for (const item of list)
      issue('validation_failed', [...base, ...item.path].join('.'), describe(item));
  }
  function markdown(field: string, text: string, baseline = '', eventPage = false) {
    const problem = checkCommunityMarkdown(text, baseline, { eventPage })[0];
    if (problem)
      issue(
        'unsafe_markdown',
        field,
        `第 ${problem.line} 行含不允许的 Markdown 语法（${problem.rule}）。`,
      );
  }
  api.signal.throwIfAborted();
  let paths = new Map<number, string>();
  if (payload && typeof payload === 'object') {
    try {
      ({ paths, payload } = localPaths(api, payload as Record<string, unknown>));
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      issue(error.code, 'files', error.message);
      return result();
    }
  }
  const parsed = payloadSchemaByType[type].safeParse(payload);
  if (!parsed.success) {
    zodIssues(parsed.error.issues, []);
    return result();
  }
  const p = parsed.data;
  switch (p.type) {
    case 'event_entry': {
      const event = eventSchema.safeParse({
        ...p.event,
        cover: 'code',
        checked: new Date().toISOString().slice(0, 10),
        order: 0,
      });
      if (!event.success) zodIssues(event.error.issues, ['event']);
      markdown('body', p.body, '', true);
      p.references.forEach((value, index) => {
        if (/https?:\/\/|\bwww\./i.test(value))
          issue('unsafe_markdown', `references.${index}`, '参考资料只填写名称，不要写网址。');
      });
      break;
    }
    case 'faq_guide':
      if (p.kind === 'faq') markdown('answer', p.answer);
      else markdown('body', p.body);
      break;
    case 'course_material': {
      let bytes = 0;
      for (const [index, path] of paths) {
        try {
          const file = await openFile(path, api.signal);
          bytes += file.info.sizeBytes;
          await file.handle.close();
        } catch (error) {
          if (!(error instanceof CliError)) throw error;
          issue(error.code, `files.${index}.path`, error.message);
        }
      }
      if (bytes > uploadPolicy.maxBytesPerSubmission)
        issue('attachment_limit', 'files', '资料文件总大小不能超过 150 MiB。');
      if (issues.length) break;
      const { items } = await api.request(ROUTES.catalogCourses, catalogCoursesResponseSchema);
      const course = items.find((item) => item.courseKey === p.courseKey);
      const category = course?.categories.find((item) => item.title === p.category);
      if (!course) issue('course_not_found', 'courseKey', '课程不存在，请重新选择课程。');
      else if (!category) issue('category_not_found', 'category', '该课程没有这个资料分类。');
      else if (category.resources.includes(p.title))
        issue('target_exists', 'title', '相同分类下已有同名资料。');
      break;
    }
    case 'quick_fix':
    case 'page_revision': {
      const source = await api.page(p.pagePath);
      const event = p.pagePath.startsWith('/events/');
      if (p.type === 'page_revision') markdown('proposedBody', p.proposedBody, source.body, event);
      else if (p.replacement !== undefined) markdown('replacement', p.replacement, '', event);
      if (source.pendingUpdate) warn('pending_update');
      if (p.baseSha256 !== source.baseSha256) {
        const read = api.client === 'mcp' ? 'scswiki_get_page_source' : 'scswiki read';
        issue('base_outdated', 'baseSha256', `页面已更新，请用 ${read} 重新读取并在新正文上修改。`);
      } else if (p.type === 'quick_fix' && p.quote) {
        const pos = uniqueQuote(source.body, p.quote, p.anchor);
        if (pos < 0)
          issue('quote_not_found', 'quote', '请逐字引用在页面或指定小节中只出现一次的原文。');
        else if (p.replacement !== undefined && !issues.length) {
          const edited =
            source.body.slice(0, pos) + p.replacement + source.body.slice(pos + p.quote.length);
          markdown('replacement', edited, source.body, event);
        }
      } else if (p.type === 'page_revision') {
        const before = source.body.trim().replace(/\r\n/g, '\n');
        const after = p.proposedBody.replace(/\r\n/g, '\n');
        if (before === after) issue('no_change', 'proposedBody', '正文没有变化。');
        if (largeRewrite(before, after)) warn('large_rewrite');
        if (
          /^\/(?:start|services|campus|career|research)\//.test(p.pagePath) &&
          !p.sourceUrls.length
        ) {
          issue('source_required', 'sourceUrls', '修改此栏目需要提供公开来源。');
        }
      }
      break;
    }
  }
  writingChecks(p, warn);
  return result();
}
