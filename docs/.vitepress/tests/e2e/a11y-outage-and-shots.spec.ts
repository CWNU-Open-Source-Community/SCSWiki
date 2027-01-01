import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

type A11yTarget = {
  url: string;
  waitForSelector: string;
};

const F21_STUDENT_PAGES: readonly A11yTarget[] = [
  { url: '/contribute/', waitForSelector: 'h1' },
  { url: '/contribute/material?course=computer-os', waitForSelector: '#title' },
  { url: '/contribute/event', waitForSelector: '#title' },
  { url: '/contribute/revise?path=/start/faq', waitForSelector: '#proposedBody' },
  { url: '/contribute/faq', waitForSelector: '#question' },
  { url: '/contribute/fix?path=/start/faq', waitForSelector: '#comment' },
  { url: '/account/', waitForSelector: 'h1' },
  { url: '/account/login', waitForSelector: 'h1' },
  { url: '/account/return?status=link_required&returnTo=%2Faccount%2F', waitForSelector: 'h1' },
  { url: '/account/identities', waitForSelector: 'h1' },
  { url: '/account/qq', waitForSelector: 'h1' },
  { url: '/account/device?code=KKKK-KKKK', waitForSelector: '.scs-device-card' },
  { url: '/account/contributions', waitForSelector: 'h1' },
  {
    url: '/account/contribution?id=3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e01',
    waitForSelector: 'h1',
  },
  { url: '/leaderboard/', waitForSelector: '.scs-lb-table' },
  { url: '/contributors/?u=linzhixing', waitForSelector: 'h1' },
  { url: '/go', waitForSelector: '.scs-go' },
];

const F21_REVIEWER_PAGES: readonly A11yTarget[] = [
  { url: '/review/', waitForSelector: '.scs-admin-action-bar' },
  {
    url: '/review/item?id=3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e02',
    waitForSelector: '.scs-admin-action-bar',
  },
];

const MODIFIED_EXISTING_PAGES: readonly A11yTarget[] = [
  { url: '/', waitForSelector: '#scs-air' },
  { url: '/start/faq', waitForSelector: 'h1' },
  { url: '/materials/computer-os', waitForSelector: 'h1' },
  { url: '/events/', waitForSelector: 'h1' },
  { url: '/about/privacy-boundary', waitForSelector: 'h1' },
  { url: '/about/contribute', waitForSelector: 'h1' },
  { url: '/faq/content-correction', waitForSelector: 'h1' },
  { url: '/events/contribute', waitForSelector: 'h1' },
];

const DARK_MODE_SPOT_CHECK_PAGES: readonly A11yTarget[] = [
  { url: '/', waitForSelector: '#scs-air' },
  { url: '/contribute/', waitForSelector: 'h1' },
  { url: '/contribute/material?course=computer-os', waitForSelector: '#title' },
  { url: '/account/', waitForSelector: 'h1' },
  { url: '/account/device?code=NNNN-NNNN', waitForSelector: '.scs-device-card' },
  { url: '/leaderboard/', waitForSelector: '.scs-lb-table' },
  { url: '/start/faq', waitForSelector: 'h1' },
  { url: '/materials/computer-os', waitForSelector: 'h1' },
  { url: '/about/privacy-boundary', waitForSelector: 'h1' },
];

async function setSessionAndTheme(
  page: Page,
  role: 'anonymous' | 'student' | 'reviewer',
  theme: 'light' | 'dark',
): Promise<void> {
  await page.evaluate(
    ({ nextRole, nextTheme }) => {
      window.localStorage.setItem('scs:mock-role', nextRole);
      if (nextRole === 'anonymous') {
        window.localStorage.removeItem('scs:session-hint');
      } else {
        window.localStorage.setItem('scs:session-hint', '1');
      }
      window.localStorage.setItem('vitepress-theme-appearance', nextTheme);
    },
    { nextRole: role, nextTheme: theme },
  );
}

type PageAxeFailure = {
  page: string;
  violations: Array<{
    id: string;
    impact: string | null | undefined;
    help: string;
    nodes: Array<{ target: unknown; failureSummary?: string }>;
  }>;
};

async function collectSeriousOrCriticalAxe(
  page: Page,
  target: A11yTarget,
  label: string,
  failures: PageAxeFailure[],
): Promise<void> {
  await page.goto(target.url);
  await expect(page.locator(target.waitForSelector).first(), label).toBeVisible();
  await expect(page.locator('.scs-state-block--loading'), label).toHaveCount(0);

  let builder = new AxeBuilder({ page });
  if (target.url === '/') {
    // F7.3: HomePage.vue (.air-launch) is a seed file outside Track F ownership; keep full scan on all other elements.
    builder = builder.exclude('.air-launch');
  }
  const report = await builder.analyze();
  const severeViolations = report.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );

  if (severeViolations.length > 0) {
    failures.push({
      page: label,
      violations: severeViolations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => ({ target: n.target, failureSummary: n.failureSummary })),
      })),
    });
  }
}

test.describe('Track F Axe accessibility scan, API outage resilience & live desktop screenshots', () => {
  test('passes @axe-core/playwright with 0 serious or critical violations across all 18 F2.1 pages and modified existing pages (light + dark)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 810 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const failures: PageAxeFailure[] = [];

    // Initialize origin storage first
    await page.goto('/');

    // 1. Anonymous login page check so AuthLoginPanel inputs are scanned too
    await setSessionAndTheme(page, 'anonymous', 'light');
    await collectSeriousOrCriticalAxe(
      page,
      { url: '/account/login', waitForSelector: 'input[name="email"]' },
      '/account/login (anonymous light)',
      failures,
    );

    // 2. Student-authenticated F2.1 pages (16 routes) + 8 modified existing pages in light theme
    await setSessionAndTheme(page, 'student', 'light');
    for (const target of [...F21_STUDENT_PAGES, ...MODIFIED_EXISTING_PAGES]) {
      await collectSeriousOrCriticalAxe(page, target, `${target.url} (student light)`, failures);
    }

    // 3. Reviewer-authenticated F2.1 review console pages (2 routes) in light & dark theme (closed & open drawer)
    for (const theme of ['light', 'dark'] as const) {
      await setSessionAndTheme(page, 'reviewer', theme);
      for (const target of F21_REVIEWER_PAGES) {
        await collectSeriousOrCriticalAxe(
          page,
          target,
          `${target.url} (reviewer ${theme})`,
          failures,
        );
      }

      // Also scan the non-blocking review drawer open in both approve & request-changes states
      await page.goto('/review/');
      await expect(page.locator('.scs-decision-form__trigger-changes')).toBeVisible();
      await page.locator('.scs-decision-form__trigger-changes').click();
      await expect(page.locator('dialog.scs-review-drawer')).toBeVisible();
      const changesReport = await new AxeBuilder({ page }).analyze();
      const changesSevere = changesReport.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      if (changesSevere.length > 0) {
        failures.push({
          page: `/review/ [requestChanges drawer] (reviewer ${theme})`,
          violations: changesSevere.map((v) => ({
            id: v.id,
            impact: v.impact,
            help: v.help,
            nodes: v.nodes.map((n) => ({ target: n.target, failureSummary: n.failureSummary })),
          })),
        });
      }

      await page.locator('.scs-decision-form__trigger-approve').click();
      await expect(page.locator('dialog.scs-review-drawer input[name="publicName"]')).toBeVisible();
      const approveReport = await new AxeBuilder({ page }).analyze();
      const approveSevere = approveReport.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      if (approveSevere.length > 0) {
        failures.push({
          page: `/review/ [approve drawer] (reviewer ${theme})`,
          violations: approveSevere.map((v) => ({
            id: v.id,
            impact: v.impact,
            help: v.help,
            nodes: v.nodes.map((n) => ({ target: n.target, failureSummary: n.failureSummary })),
          })),
        });
      }
    }

    // 4. Dark theme spot-check across student & reader pages
    await setSessionAndTheme(page, 'student', 'dark');
    for (const target of DARK_MODE_SPOT_CHECK_PAGES) {
      await collectSeriousOrCriticalAxe(page, target, `${target.url} (student dark)`, failures);
    }

    expect(failures, JSON.stringify(failures, null, 2)).toEqual([]);
  });

  test('keeps static reading pages 100% readable with zero error blocks or crashes during total API outage', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 810 });
    const uncaughtErrors: string[] = [];
    page.on('pageerror', (err) => {
      uncaughtErrors.push(err.message);
    });

    await page.addInitScript(() => {
      window.localStorage.setItem('scs:session-hint', '1');
      window.localStorage.setItem('scs:mock-role', 'student');
    });

    await page.route('**/api/v1/**', (route) => route.abort());
    await page.route('**/__scs/**', (route) => route.abort());

    const staticPages = [
      { url: '/?mock=offline', text: 'SCSWiki' },
      { url: '/start/faq?mock=offline', text: '新生常见问题' },
      { url: '/materials/c?mock=offline', text: 'C语言程序设计' },
      { url: '/events/?mock=offline', text: '活动与竞赛' },
    ] as const;

    for (const entry of staticPages) {
      await page.goto(entry.url);
      await expect(page.locator('body'), entry.url).toContainText(entry.text);
      await expect(
        page.locator('.scs-state-block--error, .scs-state-block--offline'),
        entry.url,
      ).toHaveCount(0);
    }

    expect(uncaughtErrors).toEqual([]);
  });

  test('captures 4 live 1440x810 HD desktop screenshots when SCS_CAPTURE_SHOTS_DIR is configured', async ({
    page,
  }) => {
    const shotsDir = process.env.SCS_CAPTURE_SHOTS_DIR?.trim();
    test.skip(!shotsDir, 'SCS_CAPTURE_SHOTS_DIR is not set');
    if (!shotsDir) return;

    test.setTimeout(90_000);
    await mkdir(shotsDir, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 810 });

    // 1. auth-modal-desktop-live.png
    await page.goto('/materials/computer-os');
    await setSessionAndTheme(page, 'anonymous', 'light');
    await page.goto('/materials/computer-os');
    await expect(page.locator('h1')).toContainText('计算机操作系统');

    await page.locator('.scs-account-login').click();
    const authDialog = page.locator('dialog.scs-auth-dialog');
    await expect(authDialog).toBeVisible();
    await authDialog.locator('input[name="email"]').fill('linzhixing@stu.cwnu.edu.cn');
    await page.screenshot({
      path: path.join(shotsDir, 'auth-modal-desktop-live.png'),
    });

    // 2. submission-form-desktop-live.png
    await setSessionAndTheme(page, 'student', 'light');
    await page.goto('/contribute/material?course=computer-os');
    await expect(page.locator('.scs-account-trigger')).toContainText('林知行');
    await expect(page.locator('#title')).toBeVisible();

    await page.locator('#semester').selectOption('2025-Fall');
    await page.locator('#title').fill('操作系统期末核心考点与进程调度复习整理');
    await page
      .locator('#description')
      .fill('按章节梳理进程调度、银行家死锁避免、虚拟内存页面置换与文件系统核心考点（2025 秋）。');
    await page
      .locator('#rights-statement')
      .fill(
        '本人 2025 年秋季学期结合教材与课堂板书自主整理，授权以 CC BY-SA 4.0 协议在 SCSWiki 公开共享。',
      );
    await page.locator('.scs-uploader input[type="file"]').setInputFiles({
      name: '操作系统期末复习整理.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 live screenshot sample pdf'),
    });
    await expect(page.locator('.scs-uploader__status.is-ready')).toHaveText('已安全上传至云端');
    await page.locator('.scs-file-role-row select').first().selectOption('笔记');
    await page.locator('#confirmLicense').check();
    await page.locator('#confirmPrivacy').check();

    // Frame full page from top header through aligned dual cards & green uploaded file status row
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'submission-form-desktop-live.png'),
      fullPage: true,
    });

    // 3. review-console-desktop-live.png
    await setSessionAndTheme(page, 'reviewer', 'light');
    await page.goto('/review/');
    await expect(page.locator('.scs-admin-toolbar')).toContainText('周明远');
    await expect(page.locator('.scs-admin-queue-item').first()).toContainText(
      '操作系统期末核心考点与进程调度复习整理',
    );
    await expect(page.locator('.scs-diff').first()).toBeVisible();
    await expect(page.locator('.scs-admin-action-bar')).toBeVisible();
    await page.screenshot({
      path: path.join(shotsDir, 'review-console-desktop-live.png'),
    });

    // 4. leaderboard-desktop-live.png
    await setSessionAndTheme(page, 'student', 'light');
    await page.goto('/leaderboard/');
    await expect(page.locator('.scs-lb-my-card')).toContainText('林知行');
    await expect(page.locator('.scs-lb-table tbody tr')).toHaveCount(7);
    await expect(page.locator('.scs-lb-table tbody tr.is-me')).toContainText('林知行');
    await page.screenshot({
      path: path.join(shotsDir, 'leaderboard-desktop-live.png'),
    });
  });
});
