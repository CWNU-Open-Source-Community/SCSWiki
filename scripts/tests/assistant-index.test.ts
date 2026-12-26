import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  builtinCourseMaterials,
  courseMaterials,
  type CourseMaterials,
} from '../../docs/.vitepress/materials';
import {
  buildAssistantChunks,
  buildAssistantChunksForPage,
  cleanAssistantMarkdown,
  pageUrlFromFile,
  parseAssistantMarkdown,
  readAssistantPages,
  slugifyHeading,
  type AssistantChunk,
  type AssistantIndex,
} from '../assistant-index';
import {
  buildEmbeddedChunksIncrementally,
  loadReusableEmbeddings,
  resolveGitCommit,
  writeAssistantIndexAtomically,
} from '../build-assistant-index';

describe('assistant markdown index extraction', () => {
  it('uses only the top-level front matter as page metadata', () => {
    const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-index-'));
    const file = path.join(docsRoot, 'start', 'faq.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const raw = [
      '---',
      'title: 真实页面',
      'description: 真实描述',
      'category: start',
      'audience:',
      '  - 新生',
      'content_type: experience',
      'status: needs-review',
      'maintainers:',
      '  - SCSWiki 维护组',
      'sources: []',
      '---',
      '',
      '<ContentMeta />',
      '',
      '# 正文标题',
      '',
      '```markdown',
      '---',
      'title: 示例模板',
      'status: active',
      '---',
      '```',
    ].join('\n');

    const page = parseAssistantMarkdown(raw, file, docsRoot);

    expect(page?.title).toBe('真实页面');
    expect(page?.description).toBe('真实描述');
    expect(page?.status).toBe('needs-review');
    expect(page?.markdown).toContain('title: 示例模板');
  });

  it('creates stable clean URLs and chunk metadata', () => {
    const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-index-'));
    const file = path.join(docsRoot, 'study', 'index.md');
    const page = parseAssistantMarkdown(
      [
        '---',
        'title: 专业学习总览',
        'description: 学习路线',
        'category: study',
        'audience:',
        '  - 学生',
        'content_type: verified',
        'status: active',
        'maintainers:',
        '  - SCSWiki 维护组',
        'sources: []',
        '---',
        '',
        '# 专业学习总览',
        '',
        '先建立开发环境，再学习 C/C++ 和数据结构。',
      ].join('\n'),
      file,
      docsRoot,
    );

    expect(pageUrlFromFile(file, docsRoot)).toBe('/study/');
    expect(page).not.toBeNull();

    const chunks = buildAssistantChunksForPage(page!, {
      maxChars: 120,
      targetChars: 80,
    });

    expect(chunks[0]).toMatchObject({
      category: 'study',
      content_type: 'verified',
      status: 'active',
      title: '专业学习总览',
      url: '/study/',
    });
    expect(chunks[0].headingPath).toEqual(['专业学习总览']);
  });

  it('removes standalone Vue component tags from searchable text', () => {
    expect(
      cleanAssistantMarkdown('<ContentMeta />\n\n<MaterialResourceList course="c" />\n\n正文'),
    ).toBe('正文');
  });

  it('indexes active pages fully, indexes needs-review pages as discovery-only entries, and excludes draft/archived pages', async () => {
    const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-index-'));
    const makePage = (
      title: string,
      status: 'active' | 'needs-review' | 'draft' | 'archived',
      bodyFact: string,
    ) =>
      [
        '---',
        `title: ${title}`,
        `description: ${title}简介说明`,
        'category: competitions',
        'audience:',
        '  - 学生',
        'content_type: verified',
        `status: ${status}`,
        'maintainers:',
        '  - SCSWiki 维护组',
        'sources: []',
        '---',
        '',
        `# ${title}`,
        '',
        bodyFact,
      ].join('\n');

    fs.writeFileSync(
      path.join(docsRoot, 'active.md'),
      makePage('有效页面', 'active', '已核验正文事实ABC。'),
    );
    fs.writeFileSync(
      path.join(docsRoot, 'needs-review.md'),
      makePage('待核验竞赛页', 'needs-review', '未核验秘密正文细节XYZ_DO_NOT_INDEX。'),
    );
    fs.writeFileSync(path.join(docsRoot, 'draft.md'), makePage('草稿页面', 'draft', '草稿正文。'));
    fs.writeFileSync(
      path.join(docsRoot, 'archived.md'),
      makePage('归档页面', 'archived', '归档正文。'),
    );

    const chunks = await buildAssistantChunks({ docsRoot });

    expect(chunks.map((chunk) => chunk.title)).toEqual(['有效页面', '待核验竞赛页']);
    const activeChunk = chunks.find((chunk) => chunk.title === '有效页面');
    const discoveryChunk = chunks.find((chunk) => chunk.title === '待核验竞赛页');

    expect(activeChunk?.status).toBe('active');
    expect(activeChunk?.text).toContain('已核验正文事实ABC');

    expect(discoveryChunk?.status).toBe('needs-review');
    expect(discoveryChunk?.url).toBe('/needs-review');
    expect(discoveryChunk?.text).toContain('待核验竞赛页简介说明');
    expect(discoveryChunk?.text).toContain('待核验');
    expect(discoveryChunk?.text).toContain('/needs-review');
    expect(discoveryChunk?.text).not.toContain('XYZ_DO_NOT_INDEX');
  });

  it('strips contributor boilerplate sections (维护方式, 上传前检查) from course material pages', () => {
    const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-materials-'));
    const file = path.join(docsRoot, 'materials', 'computer-os.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const page = parseAssistantMarkdown(
      [
        '---',
        'title: 计算机操作系统资料',
        'description: 计算机操作系统课程相关学习资料整理',
        'category: materials',
        'audience:',
        '  - 学生',
        'content_type: experience',
        'status: active',
        'maintainers:',
        '  - SCSWiki 维护组',
        'sources: []',
        '---',
        '',
        '# 计算机操作系统资料',
        '',
        '本页汇总操作系统学习资料。',
        '',
        '## 资料目录',
        '',
        '<MaterialResourceList course="computer-os" />',
        '',
        '## 维护方式',
        '',
        '先把文件放到对应课程目录，再修改 materials.ts。',
        '',
        '## 上传前检查',
        '',
        '不包含姓名、学号、手机号等个人信息。',
      ].join('\n'),
      file,
      docsRoot,
    );

    const chunks = buildAssistantChunksForPage(page!);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toContain('本页汇总操作系统学习资料');
    expect(chunks[0]?.text).not.toContain('维护方式');
    expect(chunks[0]?.text).not.toContain('上传前检查');
  });

  it('cleans HTML details, cards, VitePress containers, and padded Markdown tables', () => {
    const raw = [
      '<ContentMeta />',
      '<!-- 注释 -->',
      '',
      '<div class="teacher-grid">',
      '  <a class="teacher-card is-ready" href="#王娴">',
      '    <span class="teacher-card-kicker">硕士 / 助教</span>',
      '    <strong>王娴</strong>',
      '    <span>研究方向：计算机视觉</span>',
      '  </a>',
      '</div>',
      '',
      '| <div style="width: 70px">项目</div> | 内容                               |',
      '| :---------------------------------- | ---------------------------------- |',
      '| 研究领域                            | 计算机视觉                         |',
      '',
      '<details class="teacher-details">',
      '<summary>个人荣誉</summary>',
      '',
      '- 2023 年省级三等奖指导老师。',
      '',
      '</details>',
      '',
      '::: details 贡献这门课的资料',
      '请先阅读维护方式。',
      ':::',
      '',
      '```cpp',
      '#include <iostream>',
      '```',
    ].join('\n');

    const cleaned = cleanAssistantMarkdown(raw);

    expect(cleaned).not.toMatch(/<\/?(?:details|summary|div|span|a|strong)\b/i);
    expect(cleaned).not.toMatch(/^:{3,}/m);
    expect(cleaned).toContain('硕士 / 助教\n王娴\n研究方向：计算机视觉');
    expect(cleaned).toContain('| 项目 | 内容 |\n| --- | --- |\n| 研究领域 | 计算机视觉 |');
    expect(cleaned).toContain('个人荣誉：\n- 2023 年省级三等奖指导老师。');
    expect(cleaned).toContain('请先阅读维护方式。');
    expect(cleaned).toContain('#include <iostream>');
  });

  it('slugifies headings to VitePress-compatible anchors', () => {
    expect(slugifyHeading('王娴')).toBe('王娴');
    expect(slugifyHeading('邓利平（主任）')).toBe('邓利平-主任');
    expect(slugifyHeading('刘晓锋（主任）')).toBe('刘晓锋-主任');
    expect(slugifyHeading('Hello World! (Beta)')).toBe('hello-world-beta');
    expect(slugifyHeading('C++ {#cpp}')).toBe('cpp');
    expect(slugifyHeading('1. 准备 Git')).toBe('_1-准备-git');
  });

  it('deduplicates context titles, drops heading-only sections, populates anchors, and respects maxChars', () => {
    const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-index-'));
    const file = path.join(docsRoot, 'teacher', 'jys.md');
    const paragraphA = '计算机视觉方向研究内容介绍。'.repeat(18);
    const paragraphB = '课程教学与项目指导经验说明。'.repeat(18);
    const shortTail = '补充说明：以学院官网最新公示为准。';
    const page = parseAssistantMarkdown(
      [
        '---',
        'title: 教研室',
        'description: 教研室教师信息',
        'category: teacher',
        'audience:',
        '  - 学生',
        'content_type: official-source',
        'status: active',
        'maintainers:',
        '  - SCSWiki 维护组',
        'sources: []',
        '---',
        '',
        '# 教研室',
        '',
        '学院教研室总览说明。',
        '',
        '## 计算机科学与技术教研室',
        '',
        '### 王娴',
        '',
        '研究方向：计算机视觉。',
        '',
        '### 邓利平（主任）',
        '',
        paragraphA,
        '',
        paragraphB,
        '',
        shortTail,
        '',
        '### 教师速览',
        '',
        '第一组速览内容。',
        '',
        '### 教师速览',
        '',
        '第二组速览内容。',
      ].join('\n'),
      file,
      docsRoot,
    );

    expect(page).not.toBeNull();

    const chunks = buildAssistantChunksForPage(page!, {
      maxChars: 520,
      targetChars: 340,
    });

    const rootChunk = chunks[0];
    expect(rootChunk.anchor).toBeUndefined();
    expect(rootChunk.text).toBe('教研室\n学院教研室总览说明。');

    expect(
      chunks.some(
        (chunk) =>
          chunk.headingPath.length === 2 && chunk.headingPath[1] === '计算机科学与技术教研室',
      ),
    ).toBe(false);

    const wangChunk = chunks.find((chunk) => chunk.headingPath.at(-1) === '王娴');
    expect(wangChunk).toBeDefined();
    expect(wangChunk?.anchor).toBe('王娴');
    expect(wangChunk?.text).toBe('教研室 / 计算机科学与技术教研室 / 王娴\n研究方向：计算机视觉。');

    const dengChunks = chunks.filter((chunk) => chunk.headingPath.at(-1) === '邓利平（主任）');
    expect(dengChunks.length).toBe(2);
    expect(dengChunks.every((chunk) => chunk.anchor === '邓利平-主任')).toBe(true);
    expect(dengChunks.every((chunk) => chunk.text.length <= 520)).toBe(true);
    expect(dengChunks[1].text).toContain(shortTail);

    const previewChunks = chunks.filter((chunk) => chunk.headingPath.at(-1) === '教师速览');
    expect(previewChunks.map((chunk) => chunk.anchor)).toEqual(['教师速览', '教师速览-1']);
  });

  it('indexes all 18 courses / 117 files, both elective terms, and all needs-review discovery entries cleanly across real docs/', async () => {
    const pages = await readAssistantPages();
    const chunks = await buildAssistantChunks();

    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.filter((chunk) => /<\/details>/i.test(chunk.text))).toEqual([]);
    expect(
      chunks.filter((chunk) => /<\/?(?:details|summary|div|span|a|strong)\b/i.test(chunk.text)),
    ).toEqual([]);
    expect(chunks.every((chunk) => chunk.text.length <= 850)).toBe(true);

    for (const chunk of chunks) {
      const firstLine = chunk.text.split('\n', 1)[0] ?? '';
      const segments = firstLine.split(' / ');
      expect(segments[0] === chunk.title && segments[1] === chunk.title).toBe(false);
    }

    // 1. Verify 王娴 and 邓利平 teacher chunks remain intact.
    const wangChunk = chunks.find(
      (chunk) => chunk.url === '/teacher/jys' && chunk.headingPath.includes('王娴'),
    );
    expect(wangChunk).toBeDefined();
    expect(wangChunk?.anchor).toBe('王娴');
    expect(wangChunk?.text).toContain('计算机视觉');

    const dengChunk = chunks.find(
      (chunk) => chunk.url === '/teacher/jys' && chunk.headingPath.includes('邓利平（主任）'),
    );
    expect(dengChunk?.anchor).toBe('邓利平-主任');

    const communityPage = pages.find((page) => page.url === '/faq/community');
    expect(communityPage?.title).toBe('同学问答');
    expect(chunks.some((chunk) => chunk.url === '/faq/community')).toBe(true);

    // 2. Verify all built-in (18 courses, 51 resources, 117 files) and community materials are indexed,
    //    and contributor boilerplate sections (维护方式, 上传前检查) are stripped from /materials/* pages.
    const materialChunks = chunks.filter((chunk) => chunk.category === 'materials');
    expect(
      materialChunks.some((chunk) =>
        chunk.headingPath.some((h) => h === '维护方式' || h === '上传前检查'),
      ),
    ).toBe(false);

    const builtinCourses: CourseMaterials[] = Object.values(builtinCourseMaterials);
    const builtinResources = builtinCourses.flatMap((course) =>
      course.categories.flatMap((category) => category.resources),
    );
    expect(builtinCourses).toHaveLength(18);
    expect(builtinResources).toHaveLength(51);
    expect(builtinResources.flatMap((resource) => resource.files)).toHaveLength(117);

    const allMaterialText = materialChunks.map((chunk) => chunk.text).join('\n');

    for (const [courseKey, course] of Object.entries(courseMaterials)) {
      const courseUrl = `/materials/${courseKey}`;
      expect(materialChunks.some((chunk) => chunk.url === courseUrl)).toBe(true);

      for (const category of course.categories) {
        for (const resource of category.resources) {
          expect(allMaterialText).toContain(resource.title);

          for (const file of resource.files) {
            expect(allMaterialText).toContain(file.href);
          }
        }
      }
    }

    // 3. Verify elective chunks from both semesters point to /course/xk#通识教育选修课 (real anchor in xk.md).
    const xkRaw = fs.readFileSync(path.resolve('docs/course/xk.md'), 'utf8');
    expect(xkRaw).toMatch(/^##\s+通识教育选修课\s*$/m);
    expect(slugifyHeading('通识教育选修课')).toBe('通识教育选修课');

    const electiveChunks = chunks.filter(
      (chunk) => chunk.url === '/course/xk' && chunk.anchor === '通识教育选修课',
    );
    const allElectiveText = electiveChunks.map((chunk) => chunk.text).join('\n');
    expect(allElectiveText).toContain('2025-2026学年第二学期');
    expect(allElectiveText).toContain('2026-2027学年第一学期');
    expect(allElectiveText).toContain('急救与心理技能');
    expect(allElectiveText).toContain('大学美学');
    expect(allElectiveText).toContain('杨红旗');

    // 4. Verify every needs-review page in docs/ is indexed as a single discovery-only entry.
    const needsReviewPages = pages.filter((page) => page.status === 'needs-review');
    expect(needsReviewPages.length).toBeGreaterThan(0);

    const needsReviewChunks = chunks.filter((chunk) => chunk.status === 'needs-review');
    expect(needsReviewChunks).toHaveLength(needsReviewPages.length);

    for (const page of needsReviewPages) {
      const discovery = needsReviewChunks.find((chunk) => chunk.url === page.url);
      expect(discovery).toBeDefined();
      expect(discovery?.anchor).toBeUndefined();
      expect(discovery?.text).toContain('待核验');
      expect(discovery?.text).toContain(page.url);
    }
  });

  it('reuses cached embeddings incrementally and writes index files atomically with gitCommit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-cache-'));
    const indexPath = path.join(tmpDir, 'index.json');
    const makeChunk = (id: string, title: string, text: string): AssistantChunk => ({
      anchor: id,
      category: 'teacher',
      content_type: 'official-source',
      description: '测试描述',
      file: '/tmp/test.md',
      headingPath: ['教研室', title],
      id,
      sources: [],
      status: 'active',
      text,
      title,
      url: '/teacher/jys',
    });

    const chunkA = makeChunk('chunk-a', '王娴', '教研室 / 王娴\n计算机视觉');
    const chunkB = makeChunk('chunk-b', '邓利平', '教研室 / 邓利平\n图像处理');
    const chunkC = makeChunk('chunk-c', '宋艺', '教研室 / 宋艺\n机器学习');

    const gitCommit = resolveGitCommit();
    expect(gitCommit).toMatch(/^[0-9a-f]{7,40}$/i);

    const existingIndex: AssistantIndex = {
      chunkCount: 2,
      chunks: [
        { ...chunkA, embedding: [0.1, 0.2, 0.3] },
        { ...chunkC, embedding: [0.7, 0.8, 0.9] },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      embeddingDimensions: 3,
      embeddingModel: 'text-embedding-v4',
      gitCommit,
      version: 1,
    };

    await writeAssistantIndexAtomically(indexPath, existingIndex);

    // Ensure no temporary .tmp files remain in the target directory.
    expect(fs.readdirSync(tmpDir)).toEqual(['index.json']);
    const persisted = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as AssistantIndex;
    expect(persisted.gitCommit).toBe(gitCommit);

    const reusable = await loadReusableEmbeddings(indexPath, {
      embeddingDimensions: 3,
      embeddingModel: 'text-embedding-v4',
    });
    expect(reusable.size).toBe(2);

    const embedBatch = vi.fn(async (inputs: string[]) => inputs.map(() => [0.4, 0.5, 0.6]));
    const result = await buildEmbeddedChunksIncrementally([chunkA, chunkB, chunkC], reusable, {
      batchSize: 10,
      embedBatch,
    });

    expect(result.reusedCount).toBe(2);
    expect(result.embeddedCount).toBe(1);
    expect(embedBatch).toHaveBeenCalledTimes(1);
    expect(embedBatch).toHaveBeenCalledWith([chunkB.text]);
    expect(result.embeddedChunks.map((chunk) => chunk.id)).toEqual([
      'chunk-a',
      'chunk-b',
      'chunk-c',
    ]);

    expect(
      (
        await loadReusableEmbeddings(indexPath, {
          embeddingDimensions: 3,
          embeddingModel: 'other-model',
        })
      ).size,
    ).toBe(0);
    expect(
      (
        await loadReusableEmbeddings(indexPath, {
          embeddingDimensions: 4,
          embeddingModel: 'text-embedding-v4',
        })
      ).size,
    ).toBe(0);
    expect(
      (
        await loadReusableEmbeddings(path.join(tmpDir, 'missing.json'), {
          embeddingDimensions: 3,
          embeddingModel: 'text-embedding-v4',
        })
      ).size,
    ).toBe(0);
  });
});
