import { expect, test, type Page } from '@playwright/test';

type SeedOptions = {
  role: 'anonymous' | 'student' | 'reviewer' | 'admin';
  hint?: boolean;
  theme?: 'light' | 'dark';
};

async function seedBrowserSession(page: Page, options: SeedOptions): Promise<void> {
  await page.addInitScript((opts: SeedOptions) => {
    if (window.sessionStorage.getItem('__scs_e2e_seeded') === '1') {
      return;
    }
    window.sessionStorage.setItem('__scs_e2e_seeded', '1');
    window.localStorage.setItem('scs:mock-role', opts.role);
    if (opts.hint) {
      window.localStorage.setItem('scs:session-hint', '1');
    } else {
      window.localStorage.removeItem('scs:session-hint');
    }
    if (opts.theme) {
      window.localStorage.setItem('vitepress-theme-appearance', opts.theme);
    }
  }, options);
}

test.describe('Track F core interactive flows, 5 preset forms, review console & responsive', () => {
  test('completes native <dialog> 6-digit OTP login flow and updates topbar capsule', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 810 });
    await seedBrowserSession(page, { role: 'anonymous', hint: false, theme: 'light' });

    await page.goto('/materials/computer-os');
    const loginTrigger = page.locator('.scs-account-login');
    await expect(loginTrigger).toBeVisible();
    await loginTrigger.click();

    const dialog = page.locator('dialog.scs-auth-dialog');
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => (el as HTMLDialogElement).open)).toBe(true);

    await dialog.locator('input[name="email"]').fill('linzhixing@stu.cwnu.edu.cn');
    await dialog.locator('.scs-auth-code-btn').click();
    await expect(dialog).toContainText('6 位验证码已发送至邮箱');

    await dialog.locator('input[name="code"]').fill('123456');
    await dialog.locator('button[type="submit"]').click();

    await expect(dialog).not.toBeVisible();
    const accountTrigger = page.locator('.scs-account-trigger');
    await expect(accountTrigger).toBeVisible();
    await expect(accountTrigger).toContainText('林知行');
    await expect(accountTrigger).toContainText('185 贡献值');
  });

  test('submits course_material, event_entry, and page_revision forms at 1280px light', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 810 });
    await seedBrowserSession(page, { role: 'student', hint: true, theme: 'light' });

    // 1. course_material
    await page.goto('/contribute/material?course=computer-os');
    await expect(page.locator('#title')).toBeVisible();
    await page.locator('#semester').selectOption('2025-Fall');
    await page.locator('#title').fill('操作系统进程同步与死锁避免期末复习讲义');
    await page
      .locator('#description')
      .fill('涵盖信号量同步、管程、银行家算法与页面置换高频题型梳理');
    await page
      .locator('#rights-statement')
      .fill('本人 2025 年秋季学期自主整理的课程复习笔记，同意按 CC BY-SA 4.0 共享。');

    await page.locator('.scs-uploader input[type="file"]').setInputFiles({
      name: 'os-sync-notes.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 mock course material pdf'),
    });
    await expect(page.locator('.scs-uploader__status.is-ready')).toHaveText('已安全上传至云端');

    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();
    await page.locator('.scs-form-shell button[type="submit"]').click();
    await expect(page.locator('.scs-submit-done__title')).toHaveText('课程资料已提交后台审核');

    // 2. event_entry
    await page.goto('/contribute/event');
    await expect(page.locator('#title')).toBeVisible();
    await page.locator('#title').fill('西华师大计算机学院秋季算法新生程序设计邀请赛');
    await page.locator('#slug').fill('cwnu-autumn-algo-2026');
    await page.locator('#organizer').fill('西华师范大学计算机学院 ACM 集训队');
    await page
      .locator('#description')
      .fill('面向全院大一与大二本科生的个人程序设计算法入门实战邀请赛。');
    await page.locator('#event-eyebrow').fill('学科竞赛 · 算法入门');
    await page.locator('#event-schedule').fill('每年 11 月下旬周末线下机房举办');

    await page.locator('#event-aliases').fill('秋招算法赛');
    await page.locator('#event-aliases').press('Enter');
    await expect(page.locator('.scs-chip', { hasText: '秋招算法赛' })).toBeVisible();

    await page.locator('#event-tags').fill('算法');
    await page.locator('#event-tags').press('Enter');
    await expect(page.locator('.scs-tag--indigo.scs-chip', { hasText: '算法' })).toBeVisible();

    await page.locator('#event-overview-format').fill('单人线下机房上机实战');
    await page.locator('#event-overview-focus').fill('基础语法、模拟、枚举与搜索基础');
    await page
      .locator('#event-overview-preparation')
      .fill('掌握 C 或 C++ 基础语法与数组字符串操作');
    await page.locator('#event-overview-deliverable').fill('熟悉 OJ 评测流程并获得集训队选拔参考');
    await page
      .locator('#body')
      .fill(
        [
          '## 赛事背景与面向对象',
          '',
          '秋季算法新生程序设计邀请赛旨在帮助刚接触编程的大一与大二同学熟悉在线评测系统判题规则，检验课堂程序设计学习成果。',
          '',
          '## 赛制形式与准备建议',
          '',
          '- 比赛采用实时榜单反馈机制，题目难度由浅入深覆盖语法基础、贪心与简单搜索。',
          '- 建议赛前完成学院题单基础练习，熟悉标准输入输出与常见编译错误排查方法。',
        ].join('\n'),
      );
    await page.locator('#references').fill('西华师范大学计算机学院秋季程序设计邀请赛通知');
    await page.locator('#sourceUrls').fill('https://scs.cwnu.edu.cn/notices/algo-2026.htm');

    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();
    await page.locator('.scs-form-shell button[type="submit"]').click();
    await expect(page.locator('.scs-submit-done__title')).toHaveText('竞赛与活动词条已提交审核');

    // 3. page_revision
    await page.goto('/contribute/revise?path=/start/sh');
    const proposedBody = page.locator('#proposedBody');
    await expect(proposedBody).toBeEnabled();
    await expect(proposedBody).not.toHaveValue('');

    const currentBody = await proposedBody.inputValue();
    await proposedBody.fill(
      `${currentBody}\n\n## 自习室插座与用电提醒\n\n教学楼公共自习区插排仅供笔记本电脑与平板学习充电使用，离开座位时请及时拔下电源适配器。`,
    );
    await page.locator('#summary').fill('补充教学楼公共自习区插座用电安全提醒');
    await page.locator('#reason').fill('结合秋季学期教学楼自习室最新管理提示补充用电说明。');
    await page.locator('#sourceUrls').fill('https://jwc.cwnu.edu.cn/info/study-room-2026.htm');

    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();
    await page.locator('.scs-form-shell button[type="submit"]').click();
    await expect(page.locator('.scs-submit-done__title')).toHaveText('词条修订建议已提交审核');
  });

  test('submits faq_guide and quick_fix forms at 360px dark mobile', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await seedBrowserSession(page, { role: 'student', hint: true, theme: 'dark' });

    // 4. faq_guide
    await page.goto('/contribute/faq');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.locator('#question')).toBeVisible();

    await page.locator('#question').fill('宿舍路由器或校园网连接出现认证超时怎么排查');
    await page
      .locator('#answer')
      .fill(
        [
          '当客户端提示认证响应超时时，请先断开无线热点或代理软件，确认网线直连墙面信息面板接口。',
          '',
          '### 排查步骤',
          '',
          '1. 在系统网络设置中将 IPv4 与 DNS 均调整为自动获取（DHCP）。',
          '2. 重新打开校园网认证页面登录学号账号，若仍异常可通过信息中心报修。',
        ].join('\n'),
      );
    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();
    await page.locator('.scs-form-shell button[type="submit"]').click();
    await expect(page.locator('.scs-submit-done__title')).toHaveText('问答内容已提交审核');

    // 5. quick_fix
    await page.goto('/contribute/fix?path=/start/faq');
    const sourceTextarea = page.locator('.scs-quote-picker__source');
    await expect(sourceTextarea).toBeVisible();
    await expect(sourceTextarea).not.toHaveValue('');

    const pickedSnippet = await sourceTextarea.evaluate((el) => {
      const textarea = el as HTMLTextAreaElement;
      const lines = textarea.value.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (
          trimmed.length >= 10 &&
          trimmed.length <= 45 &&
          !/[<>{}`[\]()]|https?:\/\//i.test(trimmed)
        ) {
          const idx = textarea.value.indexOf(trimmed);
          if (idx >= 0) {
            textarea.focus();
            textarea.setSelectionRange(idx, idx + trimmed.length);
            return trimmed;
          }
        }
      }
      const fallback = '新生常见问题';
      const idx = textarea.value.indexOf(fallback);
      if (idx >= 0) {
        textarea.focus();
        textarea.setSelectionRange(idx, idx + fallback.length);
        return fallback;
      }
      return '';
    });
    expect(pickedSnippet.length).toBeGreaterThan(0);

    await page.getByRole('button', { name: '填入选中原文' }).click();
    await expect(page.locator('#quote')).toHaveValue(pickedSnippet);

    await page.locator('#replacement').fill(`${pickedSnippet}（2026 秋季已核实）`);
    await page.locator('#comment').fill('结合 2026 秋季迎新最新安排核实补充该处表述。');
    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();
    await page.locator('.scs-form-shell button[type="submit"]').click();
    await expect(page.locator('.scs-submit-done__title')).toHaveText('快速纠错已提交审核');
  });

  test('persists local draft across page reload and shows restored banner', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 810 });
    await seedBrowserSession(page, { role: 'student', hint: true, theme: 'light' });

    await page.goto('/contribute/faq');
    const questionText = '机房上机考试编译环境默认使用什么语言标准';
    const answerText = '学院机房 C 与 C++ 编译环境默认支持 C11 与 C++17 标准，考前可先编译验证。';

    await page.locator('#question').fill(questionText);
    await page.locator('#answer').fill(answerText);
    await expect(page.locator('.scs-form-shell__status')).toContainText('已自动保存在本机草稿箱');

    await page.reload();

    const restoredBanner = page.locator('.scs-form-shell__banner--restored');
    await expect(restoredBanner).toBeVisible();
    await expect(restoredBanner).toContainText('已恢复本机草稿');
    await expect(page.locator('#question')).toHaveValue(questionText);
    await expect(page.locator('#answer')).toHaveValue(answerText);
  });

  test('keeps form text without redirecting on 401 session expiry (?mock=401) and activates 429 countdown (?mock=429)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 810 });
    await seedBrowserSession(page, { role: 'student', hint: true, theme: 'light' });

    // 1. 401 mid-form keeps text and never redirects
    await page.goto('/contribute/faq?mock=401');
    const q401 = '创新实验室工位申请一般在每学期什么时候开放';
    const a401 =
      '学院本科生创新实验室通常在每学期开学后第二周发布纳新与工位申请通知，需准备个人学习计划。';

    await page.locator('#question').fill(q401);
    await page.locator('#answer').fill(a401);
    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();
    await page.locator('.scs-form-shell button[type="submit"]').click();

    const warningBanner = page.locator('.scs-form-shell__banner--warning');
    await expect(warningBanner).toBeVisible();
    await expect(warningBanner).toContainText('登录已过期，内容已保存在本机');
    expect(new URL(page.url()).pathname).toBe('/contribute/faq');
    await expect(page.locator('#question')).toHaveValue(q401);
    await expect(page.locator('#answer')).toHaveValue(a401);

    // 2. 429 rate-limited submit activates disabled countdown button
    await page.evaluate(() => {
      window.localStorage.setItem('scs:mock-role', 'student');
      window.localStorage.setItem('scs:session-hint', '1');
    });
    await page.goto('/contribute/faq?mock=429');
    await page.locator('#question').fill('选修课退补选阶段选课结果何时正式生效');
    await page
      .locator('#answer')
      .fill('退补选截止后教务系统会在次日同步正式课表，期间可在已选课程列表中确认状态。');
    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();

    const submitBtn = page.locator('.scs-form-shell button[type="submit"]');
    await submitBtn.click();

    await expect(submitBtn).toBeDisabled();
    await expect(submitBtn).toHaveText(/请 \d+ 秒后再试/);
  });

  test('handles file upload progress, simulated network failure, retry recovery, and submission', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 810 });
    await seedBrowserSession(page, { role: 'student', hint: true, theme: 'light' });

    await page.goto('/contribute/material?course=computer-os');
    await page.locator('#title').fill('操作系统虚拟内存与页面置换算法专题笔记');
    await page
      .locator('#description')
      .fill('整理 OPT、FIFO、LRU 与 Clock 置换算法例题推导与缺页率计算步骤');
    await page
      .locator('#rights-statement')
      .fill('本人结合课堂讲授独立整理的例题推导笔记，授权按 CC BY-SA 4.0 共享。');

    await page.locator('.scs-uploader input[type="file"]').setInputFiles({
      name: 'fail-notes.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 simulated transient failure pdf'),
    });

    const failedRow = page.locator('.scs-uploader__row.is-failed');
    const retryBtn = page.locator('.scs-uploader__btn--retry');
    await expect(failedRow).toBeVisible();
    await expect(retryBtn).toHaveText('重试');

    await retryBtn.click();
    await expect(page.locator('.scs-uploader__status.is-ready')).toHaveText('已安全上传至云端');

    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();
    await page.locator('.scs-form-shell button[type="submit"]').click();
    await expect(page.locator('.scs-submit-done__title')).toHaveText('课程资料已提交后台审核');
  });

  test('jumps directly to /materials/computer-os via topbar #M-OS search + Enter and via /go?c=M-OS', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 810 });
    await seedBrowserSession(page, { role: 'anonymous', hint: false, theme: 'light' });

    await page.goto('/');
    await page.locator('.air-find').click();

    const searchInput = page.locator('#air-lookup input[type="search"]');
    await expect(searchInput).toBeVisible();
    await searchInput.fill('#M-OS');
    await expect(page.locator('#air-results .air-row').first()).toContainText('计算机操作系统');

    await searchInput.press('Enter');
    await expect(page).toHaveURL(/\/materials\/computer-os(?:$|[?#])/);
    await expect(page.locator('h1')).toContainText('计算机操作系统');

    await page.goto('/go?c=M-OS');
    await expect(page).toHaveURL(/\/materials\/computer-os(?:$|[?#])/);
    await expect(page.locator('h1')).toContainText('计算机操作系统');
  });

  test('enforces strict 0-2px radii in maintainer review console, uses non-blocking drawer per action, and preserves multiline feedback', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 810 });
    await seedBrowserSession(page, { role: 'reviewer', hint: true, theme: 'light' });

    await page.goto('/review/');
    await expect(page.locator('.scs-admin-console')).toBeVisible();
    await expect(page.locator('.scs-admin-queue-item').first()).toBeVisible();
    await expect(page.locator('.scs-diff').first()).toBeVisible();
    await expect(page.locator('.scs-admin-action-bar')).toBeVisible();

    // Bottom sticky bar is slim: only clean action triggers, no inline selects/inputs/textareas
    await expect(
      page.locator(
        '.scs-admin-action-bar input, .scs-admin-action-bar select, .scs-admin-action-bar textarea',
      ),
    ).toHaveCount(0);

    const barSquareSelectors = [
      '.scs-admin-toolbar',
      '.scs-admin-queue-item',
      '.scs-admin-queue__search input[type="search"]',
      '.scs-diff',
      '.scs-decision-form__trigger-internal',
      '.scs-decision-form__trigger-changes',
      '.scs-decision-form__trigger-reject',
      '.scs-decision-form__trigger-approve',
    ] as const;

    for (const selector of barSquareSelectors) {
      const target = page.locator(selector).first();
      await expect(target, selector).toBeVisible();
      const radii = await target.evaluate((el) => {
        const style = window.getComputedStyle(el);
        return {
          tl: Number.parseFloat(style.borderTopLeftRadius),
          tr: Number.parseFloat(style.borderTopRightRadius),
          bl: Number.parseFloat(style.borderBottomLeftRadius),
          br: Number.parseFloat(style.borderBottomRightRadius),
        };
      });
      expect(radii.tl, `${selector} borderTopLeftRadius`).toBeLessThanOrEqual(2);
      expect(radii.tr, `${selector} borderTopRightRadius`).toBeLessThanOrEqual(2);
      expect(radii.bl, `${selector} borderBottomLeftRadius`).toBeLessThanOrEqual(2);
      expect(radii.br, `${selector} borderBottomRightRadius`).toBeLessThanOrEqual(2);
    }

    const avatarRadius = await page
      .locator('.scs-admin-user__avatar')
      .first()
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).borderTopLeftRadius));
    expect(avatarRadius).toBeGreaterThanOrEqual(14);

    const drawer = page.locator('dialog.scs-review-drawer');

    // 1. Open 审核通过 drawer for first ticket (course_material with attachment)
    await page.locator('.scs-decision-form__trigger-approve').click();
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('input[name="publicName"]')).toBeVisible();
    await expect(drawer.locator('.scs-decision-form__score-select')).toBeVisible();
    await expect(drawer.locator('textarea[name="noteToAuthor"]')).toBeVisible();
    await expect(drawer.locator('.scs-review-drawer__chip')).toHaveCount(0);

    // Verify strict 0-2px radii inside the drawer too
    for (const selector of [
      'dialog.scs-review-drawer',
      'dialog.scs-review-drawer .scs-decision-form__score-select',
      'dialog.scs-review-drawer textarea[name="noteToAuthor"]',
      'dialog.scs-review-drawer .scs-decision-form__approve-btn',
    ] as const) {
      const target = page.locator(selector).first();
      const radii = await target.evaluate((el) => {
        const style = window.getComputedStyle(el);
        return [
          Number.parseFloat(style.borderTopLeftRadius),
          Number.parseFloat(style.borderTopRightRadius),
          Number.parseFloat(style.borderBottomLeftRadius),
          Number.parseFloat(style.borderBottomRightRadius),
        ];
      });
      for (const r of radii) expect(r, selector).toBeLessThanOrEqual(2);
    }

    // Non-blocking check: page is NOT modal/inert and left content stays interactive while drawer is open
    const isModal = await drawer.evaluate((el) => el.matches(':modal'));
    expect(isModal).toBe(false);
    const attachmentToggle = page.locator('.scs-admin-attachments__toggle').first();
    await attachmentToggle.click();
    await expect(attachmentToggle).toHaveAttribute('aria-expanded', 'true');

    // Esc safely closes drawer without submitting
    await page.keyboard.press('Escape');
    await expect(drawer).not.toBeVisible();
    await expect(page.locator('.scs-admin-toolbar__stat')).not.toContainText('本次已审 1 条');

    // Reopen 审核通过 drawer and approve with multiline note
    await page.locator('.scs-decision-form__trigger-approve').click();
    await expect(drawer).toBeVisible();
    await drawer
      .locator('textarea[name="noteToAuthor"]')
      .fill('考点梳理完整，排版规范：\n- 章节结构清晰\n- 感谢整理共享');
    await drawer.locator('.scs-decision-form__approve-btn').click();
    await expect(drawer).not.toBeVisible();
    await expect(page.locator('.scs-admin-toolbar__stat')).toContainText('本次已审 1 条');
    await expect(page.locator('.scs-review-head__title')).toContainText(
      '更新 2026 年计算机学院转专业考核细则',
    );

    // 2. On second ticket, verify 内部备注 drawer is isolated and renders multiline history with pre-wrap
    await page.locator('.scs-decision-form__trigger-internal').click();
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('select[name="points"]')).toHaveCount(0);
    await expect(drawer.locator('textarea[name="noteToAuthor"]')).toHaveCount(0);
    const internalText = '内部核验记录：\n1. 已查验学院官网通知\n2. 需作者补全发布日期';
    await drawer.locator('textarea[name="internalNote"]').fill(internalText);
    await drawer.locator('.scs-decision-form__submit-internal').click();
    await expect(drawer).not.toBeVisible();

    const historyNote = page.locator('.scs-review-history__note-body').last();
    await expect(historyNote).toHaveText(internalText);
    const historyWhiteSpace = await historyNote.evaluate(
      (el) => window.getComputedStyle(el).whiteSpace,
    );
    expect(historyWhiteSpace).toBe('pre-wrap');

    // 3. Open 退回修改 drawer: hides points/publicNames, appends quick reason chips + custom line, preserves newlines
    await page.locator('.scs-decision-form__trigger-changes').click();
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('select[name="points"]')).toHaveCount(0);
    await expect(drawer.locator('input[name="publicName"]')).toHaveCount(0);

    const noteTextarea = drawer.locator('textarea[name="noteToAuthor"]');
    await expect(noteTextarea).toHaveValue('');

    // Empty submit triggers inline validation without closing drawer
    await drawer.locator('.scs-decision-form__submit-changes').click();
    await expect(drawer.locator('.scs-review-drawer__alert')).toContainText('至少 2 个字');

    // Click quick chips to append bullet lines, then press Enter to add a 3rd custom line
    await drawer.getByRole('button', { name: '+ 隐私边界' }).click();
    await drawer.getByRole('button', { name: '+ 死链 / 外链' }).click();
    await noteTextarea.press('Enter');
    await page.keyboard.type('- 补充要求：请注明 2026 年教务处通知发布日期');

    const submittedMultiline = await noteTextarea.inputValue();
    expect(submittedMultiline.split('\n')).toHaveLength(3);

    await drawer.locator('.scs-decision-form__submit-changes').click();
    await expect(drawer).not.toBeVisible();
    await expect(page.locator('.scs-admin-toolbar__stat')).toContainText('本次已审 2 条');

    // 4. Navigate via SPA (preserving in-memory mock state) to verify notifications & contributor detail render multiline feedback with pre-wrap
    await page.locator('.scs-admin-toolbar__link').click();
    await expect(page.locator('.scs-account-trigger')).toBeVisible();
    await page.locator('.scs-account-trigger').click();
    await page.locator('.scs-account-panel a[href="/account/contributions"]').click();

    const notifBody = page.locator('.scs-notif-item__body').first();
    await expect(notifBody).toHaveText(submittedMultiline);
    expect(await notifBody.evaluate((el) => window.getComputedStyle(el).whiteSpace)).toBe(
      'pre-wrap',
    );

    await page.locator('.scs-notif-item').first().locator('.scs-notif-link').click();
    const authorNoteBody = page.locator('.scs-review-note__body');
    await expect(authorNoteBody).toHaveText(submittedMultiline);
    expect(await authorNoteBody.evaluate((el) => window.getComputedStyle(el).whiteSpace)).toBe(
      'pre-wrap',
    );

    // 5. Mobile bottom-sheet adaptation (360px & 320px) with zero horizontal overflow
    for (const vp of [
      { width: 360, height: 800 },
      { width: 320, height: 720 },
    ] as const) {
      await page.setViewportSize(vp);
      await page.goto('/review/');
      await expect(page.locator('.scs-admin-action-bar')).toBeVisible();
      await page.locator('.scs-decision-form__trigger-reject').click();
      await expect(drawer).toBeVisible();
      await expect(page.locator('.scs-review-drawer-backdrop')).toBeVisible();
      const fitsViewport = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(fitsViewport, `mobile review drawer overflow @ ${vp.width}px`).toBe(true);
      await page.locator('.scs-review-drawer__close').click();
      await expect(drawer).not.toBeVisible();
    }
  });

  test('aligns the privacy and Git attribution controls on the account page', async ({ page }) => {
    await seedBrowserSession(page, { role: 'student', hint: true });
    await page.goto('/account/');
    const controls = page.locator('.scs-account-fieldset input');
    await expect(controls).toHaveCount(4);

    for (const width of [1024, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const rows = await controls.evaluateAll((inputs) =>
        inputs.map((input) => {
          const label = (input as HTMLInputElement).labels![0];
          return [input, label].map((el) => el.getBoundingClientRect().left);
        }),
      );
      for (const row of rows) expect(row, `option columns at ${width}px`).toEqual(rows[0]);
    }
  });

  test('keeps signed-in header actions visible and usable with a long display name', async ({
    page,
  }) => {
    await seedBrowserSession(page, { role: 'student', hint: true });
    await page.goto('/account/');
    const account = page.locator('.scs-account-trigger');
    await expect(page.locator('.air-assistant .scs-assistant__toggle')).toBeVisible();
    // Stress the space available to the name without changing the shared account fixture.
    await account.locator('.scs-account-trigger__name').evaluate((el) => {
      el.textContent = '星河漫游者与小伙伴们';
    });

    for (const width of [320, 390, 431, 768, 921, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      const fits = await page.locator('.air-line').evaluate((bar) => {
        const [logo, topics, actions] = bar.children;
        const nav = topics.clientWidth ? topics : actions;
        return (
          document.documentElement.scrollWidth <= window.innerWidth &&
          logo.scrollWidth <= logo.clientWidth &&
          actions.scrollWidth <= actions.clientWidth &&
          logo.getBoundingClientRect().right <= nav.getBoundingClientRect().left &&
          actions.getBoundingClientRect().right <= window.innerWidth
        );
      });
      expect(fits, `header at ${width}px`).toBe(true);
    }

    await page.setViewportSize({ width: 320, height: 720 });
    await account.click();
    await expect(page.locator('.scs-account-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(account).toBeFocused();
    const menu = page.locator('.air-menu');
    await menu.click();
    await expect(page.locator('.air-topics a').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
  });

  test('supports keyboard-only navigation and zero horizontal overflow on 360px/320px dark mobile', async ({
    page,
  }) => {
    // 1. Pure keyboard modal open -> Tab focus -> Escape dismiss
    await page.setViewportSize({ width: 1280, height: 810 });
    await seedBrowserSession(page, { role: 'anonymous', hint: false, theme: 'light' });

    await page.goto('/start/faq');
    const loginLink = page.locator('.scs-account-login');
    await loginLink.focus();
    await page.keyboard.press('Enter');

    const authDialog = page.locator('dialog.scs-auth-dialog');
    await expect(authDialog).toBeVisible();
    await page.keyboard.press('Tab');
    const focusedInsideDialog = await authDialog.evaluate((el) =>
      el.contains(document.activeElement),
    );
    expect(focusedInsideDialog).toBe(true);

    await page.keyboard.press('Escape');
    await expect(authDialog).not.toBeVisible();

    // Toggle dark mode via reader toolbar button
    const darkToggle = page.locator('button[aria-label="切换深色模式"]');
    await darkToggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveClass(/dark/);

    // 2. Pure keyboard form completion (focus / type / Tab / Space / Enter)
    await page.evaluate(() => {
      window.localStorage.setItem('scs:mock-role', 'student');
      window.localStorage.setItem('scs:session-hint', '1');
    });
    await page.goto('/contribute/faq');
    await expect(page.locator('#question')).toBeVisible();

    await page.locator('#question').focus();
    await page.keyboard.type('Linux 终端常用文件权限修改命令有哪些注意事项');
    await page.locator('#answer').focus();
    await page.keyboard.type(
      '可使用 chmod 修改文件读写执行权限，日常开发建议仅赋予必要的用户级执行权限以保障安全。',
    );

    await page.locator('#confirmLicense').focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#confirmLicense')).toBeChecked();

    await page.locator('#confirmPrivacy').focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#confirmPrivacy')).toBeChecked();

    await page.locator('.scs-form-shell button[type="submit"]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.scs-submit-done__title')).toHaveText('问答内容已提交审核');

    // 3. 360x800 and 320x720 dark mobile responsive: .air-github hidden & zero horizontal overflow
    const mobileViewports = [
      { width: 360, height: 800 },
      { width: 320, height: 720 },
    ] as const;
    const responsiveRoutes = [
      '/',
      '/start/faq',
      '/contribute/',
      '/contribute/material?course=computer-os',
      '/leaderboard/',
    ] as const;

    for (const vp of mobileViewports) {
      await page.setViewportSize(vp);
      for (const routePath of responsiveRoutes) {
        await page.goto(routePath);
        await expect(page.locator('.air-github'), `${routePath} @ ${vp.width}px`).not.toBeVisible();
        const fitsViewport = await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        );
        expect(fitsViewport, `${routePath} overflow @ ${vp.width}px`).toBe(true);
      }
    }
  });
});
