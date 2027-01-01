import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

type SeedOptions = {
  role: 'anonymous' | 'student' | 'reviewer' | 'admin';
  hint?: boolean;
  theme?: 'light' | 'dark';
};

async function seedSession(page: Page, options: SeedOptions): Promise<void> {
  await page.addInitScript((opts: SeedOptions) => {
    const key = `__scs_qq_review_seeded_${opts.role}_${opts.theme ?? 'light'}`;
    if (window.sessionStorage.getItem(key) === '1') {
      return;
    }
    window.sessionStorage.setItem(key, '1');
    window.localStorage.setItem('scs:mock-role', opts.role);
    if (opts.hint !== false) {
      window.localStorage.setItem('scs:session-hint', '1');
    } else {
      window.localStorage.removeItem('scs:session-hint');
    }
    if (opts.theme) {
      window.localStorage.setItem('vitepress-theme-appearance', opts.theme);
    }
  }, options);
}

async function assertNoSeriousAxeViolations(page: Page, contextLabel: string): Promise<void> {
  const report = await new AxeBuilder({ page }).analyze();
  const severe = report.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    severe.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })),
    })),
    `Axe serious/critical violations on ${contextLabel}`,
  ).toEqual([]);
}

test.describe('Review queue multi-status recall & QQ group @reminder settings E2E', () => {
  test('recalls returned (待修改) and resolved (已处理) tickets with isolated pending counts, multiline pre-wrap notes, internal notes, 0-2px sharp corners, and 320px responsive layout', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 900 });
    await seedSession(page, { role: 'reviewer', hint: true, theme: 'light' });

    await page.goto('/review/');
    await expect(page.locator('.scs-admin-console')).toBeVisible();
    await expect(page.locator('.scs-admin-toolbar__stat')).toContainText('待审 6 条');

    // Verify 4 scope filter buttons and sharp 0-2px border-radius aesthetic
    const scopeGroup = page.getByRole('group', { name: '队列状态筛选' });
    await expect(scopeGroup.getByRole('button', { name: /待审核/ })).toContainText('5');
    await expect(scopeGroup.getByRole('button', { name: /我认领/ })).toContainText('1');
    await expect(scopeGroup.getByRole('button', { name: /待修改/ })).toContainText('1');
    await expect(scopeGroup.getByRole('button', { name: /已处理/ })).toContainText('1');

    const maxScopeRadiusPx = await scopeGroup
      .locator('.scs-admin-scope-btn')
      .first()
      .evaluate((el) => parseFloat(window.getComputedStyle(el).borderTopLeftRadius || '0'));
    expect(maxScopeRadiusPx).toBeLessThanOrEqual(2);

    // 1. Switch to 我认领, return sub5 for changes with a multiline note, and verify count updates cleanly
    await scopeGroup.getByRole('button', { name: /我认领/ }).click();
    await expect(page.locator('.scs-admin-queue-item')).toHaveCount(1);
    await expect(page.locator('.scs-review-head__title')).toContainText(
      '计算机网络自顶向下实验抓包报告模板',
    );

    await page.locator('.scs-decision-form__trigger-changes').click();
    const multilineFeedback =
      '请按以下两点补充修订：\n1. 补充抓包实验拓扑图说明\n2. 移除压缩包内残留临时缓存目录';
    await page.locator('textarea[name="noteToAuthor"]').fill(multilineFeedback);
    await page.getByRole('button', { name: '确认退回修改' }).click();

    // Pending count drops from 6 -> 5 while 待修改 increments from 1 -> 2!
    await expect(page.locator('.scs-admin-toolbar__stat')).toContainText('待审 5 条');
    await expect(scopeGroup.getByRole('button', { name: /待修改/ })).toContainText('2');

    // 2. Switch to 待修改 and inspect both the newly returned ticket and existing sub7
    await scopeGroup.getByRole('button', { name: /待修改/ }).click();
    await expect(page).toHaveURL(/state=changes_requested/);
    await expect(page.locator('.scs-admin-queue-item')).toHaveCount(2);
    // Top pending count stays strictly isolated at 5
    await expect(page.locator('.scs-admin-toolbar__stat')).toContainText('待审 5 条');

    await page
      .locator('.scs-admin-queue-item', { hasText: '计算机网络自顶向下实验抓包报告模板' })
      .click();
    await expect(page).toHaveURL(/\/review\/item\?.*state=changes_requested/);
    await expect(page.locator('.scs-admin-queue-item.vp-raw').first()).toBeVisible();
    await expect(page.locator('.scs-review-head__title')).toContainText(
      '计算机网络自顶向下实验抓包报告模板',
    );
    const historyNote = page.locator('.scs-review-history__note-body').first();
    await expect(historyNote).toContainText('1. 补充抓包实验拓扑图说明');
    await expect(historyNote).toContainText('2. 移除压缩包内残留临时缓存目录');
    const noteWhiteSpace = await historyNote.evaluate(
      (el) => window.getComputedStyle(el).whiteSpace,
    );
    expect(noteWhiteSpace).toBe('pre-wrap');

    // Append a multiline internal note on the returned ticket
    await page.locator('.scs-decision-form__trigger-internal').click();
    await page
      .locator('.scs-review-drawer textarea[name="internalNote"]')
      .fill('回查跟进：\n已通知作者参照最新学院通知修订');
    await page.locator('.scs-decision-form__submit-internal').click();
    await expect(page.locator('.scs-review-history')).toContainText(
      '已通知作者参照最新学院通知修订',
    );

    // 3. Switch to 已处理 and verify VirusTotal + AI prereview + sub-filters + Axe in light & dark themes
    await scopeGroup.getByRole('button', { name: /已处理/ }).click();
    await expect(page).toHaveURL(/state=resolved/);
    await expect(page.locator('.scs-admin-toolbar__stat')).toContainText('待审 5 条');
    await page
      .locator('.scs-admin-queue-item', { hasText: '离散数学图论与树章节课后习题详解' })
      .click();
    await expect(page.locator('.scs-review-head__title')).toContainText(
      '离散数学图论与树章节课后习题详解',
    );
    await expect(page.locator('.scs-review-detail')).toContainText('0/72 报毒');
    await expect(page.locator('.scs-review-history')).toContainText(
      '已核对离散数学教材第 7-8 章习题题号无误',
    );

    await assertNoSeriousAxeViolations(page, '/review/?state=resolved (light)');

    // Sub-filter switch: 已通过 (1) vs 未通过 (0)
    const subFilterGroup = page.getByRole('group', { name: '已处理工单结果细分' });
    await subFilterGroup.getByRole('button', { name: '已通过' }).click();
    await expect(page).toHaveURL(/status=approved/);
    await expect(page.locator('.scs-admin-queue-item')).toHaveCount(1);

    await subFilterGroup.getByRole('button', { name: '未通过' }).click();
    await expect(page).toHaveURL(/status=rejected/);
    await expect(page.locator('.scs-admin-queue__state')).toContainText(
      '当前筛选条件下暂无匹配工单',
    );

    // Dark theme Axe check + 320px mobile zero horizontal overflow
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
    });
    await page.goto('/review/?state=resolved');
    await expect(page.locator('.scs-admin-queue-item')).toHaveCount(1);
    await assertNoSeriousAxeViolations(page, '/review/?state=resolved (dark)');

    await page.setViewportSize({ width: 320, height: 740 });
    const hasReviewOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasReviewOverflow).toBe(false);
  });

  test('manages QQ group @reminder switch on /account/qq with 3-tier privacy explanation, Axe compliance, and 320px zero overflow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await seedSession(page, { role: 'student', hint: true, theme: 'light' });

    await page.goto('/account/qq');
    await expect(
      page.getByRole('heading', { name: '投稿审核状态群内 @提醒与隐私保护' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'QQ 双通道状态与单聊私信开通指引' }),
    ).toBeVisible();
    await expect(page.locator('[data-channel="group"]')).toContainText('群聊身份');
    await expect(page.locator('[data-channel="group"]')).toContainText('已绑定');
    await expect(page.locator('[data-channel="c2c"]')).toContainText('单聊私信通道');
    await expect(page.locator('[data-channel="c2c"]')).toContainText('未开通');

    const policySection = page.locator('.scs-qq-policy-list');
    await expect(policySection).toContainText('审核通过');
    await expect(policySection).toContainText('绝不在群公屏公开任何具体退回修改原因');
    await expect(policySection).toContainText('严禁发送到任何公开 QQ 群');

    const notifyCheckbox = page.locator('input[name="qqGroupNotifyEnabled"]');
    await expect(notifyCheckbox).toBeChecked();
    await expect(page.locator('.scs-skeleton-lines')).toHaveCount(0);
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);

    await assertNoSeriousAxeViolations(page, '/account/qq (light)');

    // Toggle off & back on
    await notifyCheckbox.uncheck();
    await expect(notifyCheckbox).not.toBeChecked();
    await expect(page.getByRole('status')).toContainText('已关闭群内 @提醒');

    await notifyCheckbox.check();
    await expect(notifyCheckbox).toBeChecked();
    await expect(page.getByRole('status')).toContainText('已开启群内 @提醒');

    // Dark mode Axe check + 320px mobile overflow check
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
    });
    await page.goto('/account/qq');
    await expect(
      page.getByRole('heading', { name: '投稿审核状态群内 @提醒与隐私保护' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'QQ 双通道状态与单聊私信开通指引' }),
    ).toBeVisible();
    await expect(page.locator('[data-channel="group"]')).toContainText('群聊身份');
    await expect(page.locator('[data-channel="group"]')).toContainText('已绑定');
    await expect(page.locator('[data-channel="c2c"]')).toContainText('单聊私信通道');
    await expect(page.locator('[data-channel="c2c"]')).toContainText('未开通');
    await expect(page.locator('.scs-skeleton-lines')).toHaveCount(0);
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    await assertNoSeriousAxeViolations(page, '/account/qq (dark)');

    await page.setViewportSize({ width: 320, height: 740 });
    const hasQqPageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasQqPageOverflow).toBe(false);
  });
});
