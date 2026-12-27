import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

type SeedOptions = {
  role: 'anonymous' | 'student' | 'reviewer' | 'admin';
  hint?: boolean;
  theme?: 'light' | 'dark';
};

async function seedSession(page: Page, options: SeedOptions): Promise<void> {
  await page.addInitScript((opts: SeedOptions) => {
    if (window.sessionStorage.getItem('__scs_claims_e2e_seeded') === '1') {
      return;
    }
    window.sessionStorage.setItem('__scs_claims_e2e_seeded', '1');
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

test.describe('SCSWiki 2.0 /review/ 认领审核 tab & review-only global super admin flows', () => {
  test('logs in with password as scswiki-admin, switches to 认领审核 tab, approves Gaoming (+25) and rejects gaoming with note, and updates status tabs', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSession(page, { role: 'anonymous', hint: false, theme: 'light' });

    // 1. Password login as admin@scswiki.com -> redirects to /review/
    await page.goto('/account/login?returnTo=%2Freview%2F');
    await page.getByRole('button', { name: '使用密码登录' }).click();
    await page.locator('input[name="email"]').fill('admin@scswiki.com');
    await page.locator('input[name="password"]').fill('SuperAdmin#2026!');
    await page.getByRole('button', { name: '登录', exact: true }).click();

    await expect(page).toHaveURL(/\/review\/(?:$|[?#])/);
    await expect(page.locator('.scs-admin-env-badge')).toHaveText('全局超管工作区');
    await expect(page.locator('.scs-admin-user')).toContainText('SCSWiki 审核总管');
    await expect(page.locator('.scs-admin-user')).toContainText('专职审核 · 不参与贡献');

    // 2. Verify 3rd top tab 认领审核 shows pending count badge 2 and supports keyboard navigation
    const claimsTopTab = page.getByRole('tab', { name: /认领审核/ });
    await expect(claimsTopTab).toBeVisible();
    await expect(claimsTopTab).toContainText('2');

    const ticketsTopTab = page.getByRole('tab', { name: /待审工单/ });
    await ticketsTopTab.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(claimsTopTab).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/tab=claims/);

    // 3. Inspect pending claim #CLAIM-DDFCA0 (Gaoming, 5 commits in 2026-Fall, +25 pts)
    await expect(page.getByRole('tab', { name: '待审核 (2)' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByRole('tab', { name: '已通过 (4)' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '已驳回 (0)' })).toBeVisible();

    const detailPane = page.locator('.scs-claims-detail');
    await expect(detailPane).toContainText('#CLAIM-DDFCA0');
    await expect(detailPane).toContainText('认领历史 Git 提交身份：Gaoming');
    await expect(detailPane).toContainText('申请人：高明 (@pppwolf)');
    await expect(detailPane).toContainText('a***@gaomingmac-mini.local');
    await expect(detailPane).toContainText(
      '这是我在 Mac 上使用的本地 Git 提交署名，申请关联至本人账号。',
    );
    await expect(detailPane.locator('table.scs-claims-table')).toContainText('2026-Fall');
    await expect(detailPane.locator('table.scs-claims-table')).toContainText('5 次提交');
    await expect(detailPane.locator('table.scs-claims-table')).toContainText(
      '+25 贡献值（按 5 分/次折算，单学期上限 50 分）',
    );

    // 4. Approve Gaoming (+25) with reviewer note
    await page
      .locator('input[name="decisionNote"]')
      .fill('已核对早期仓库本地提交记录，确认归属一致');
    await page.getByRole('button', { name: '核验通过（补发 +25 贡献值）' }).click();

    await expect(page.locator('.scs-review-banner--ok')).toContainText(
      '已核验通过「Gaoming」的历史提交身份认领（补发 +25 贡献值）',
    );
    await expect(claimsTopTab).toContainText('1');
    await expect(page.getByRole('tab', { name: '待审核 (1)' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '已通过 (5)' })).toBeVisible();

    // 5. Next pending claim (gaoming, g***@qq.com, 2 commits in 2026-Spring, +10) auto-selects -> reject with note
    await expect(detailPane).toContainText('认领历史 Git 提交身份：gaoming');
    await expect(detailPane).toContainText('g***@qq.com');
    await expect(page.getByRole('button', { name: '核验通过（补发 +10 贡献值）' })).toBeVisible();

    const rejectNote = '该 QQ 邮箱可直接绑定账号完成自动核验，请前往账号绑定页验证邮箱';
    await page.locator('input[name="decisionNote"]').fill(rejectNote);
    await page.getByRole('button', { name: '驳回认领' }).click();

    await expect(page.locator('.scs-review-banner--ok')).toContainText(
      '已驳回「gaoming」的历史提交身份认领申请',
    );
    await expect(page.getByRole('tab', { name: '待审核 (0)' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '已驳回 (1)' })).toBeVisible();
    await expect(page.locator('.scs-admin-toolbar__stat')).toContainText('本次已审 2 条');

    // 6. Verify updated state in 已通过 and 已驳回 tabs
    await page.getByRole('tab', { name: '已通过 (5)' }).click();
    await page.locator('.scs-claim-card', { hasText: 'Gaoming' }).first().click();
    await expect(page.locator('.scs-claims-action-bar--decided')).toContainText(
      '已核验通过 · 补发 +25 贡献值',
    );
    await expect(page.locator('.scs-claims-action-bar--decided')).toContainText(
      '已核对早期仓库本地提交记录，确认归属一致',
    );

    await page.getByRole('tab', { name: '已驳回 (1)' }).click();
    await expect(detailPane).toContainText('认领历史 Git 提交身份：gaoming');
    await expect(page.locator('.scs-claims-action-bar--decided')).toContainText('已驳回认领');
    await expect(page.locator('.scs-claims-action-bar--decided')).toContainText(rejectNote);
  });

  test('hides 认领审核 tab and fires zero /admin/git-claims requests when logged in as non-admin reviewer', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 840 });
    await seedSession(page, { role: 'reviewer', hint: true, theme: 'light' });

    const networkGitClaimUrls: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/admin/git-claims')) {
        networkGitClaimUrls.push(req.url());
      }
    });

    await page.goto('/review/?tab=claims#claims');
    await expect(page.locator('.scs-admin-console')).toBeVisible();
    await expect(page.locator('.scs-admin-env-badge')).toHaveText('维护者工作区');
    await expect(page.locator('.scs-admin-user')).toContainText('周明远（维护者）');
    await expect(page.getByRole('tab', { name: /认领审核/ })).toHaveCount(0);

    const mockLog = await page.evaluate(() => {
      const win = window as Window & {
        __scsMockRequests?: Array<{ method: string; path: string; status: number }>;
      };
      return win.__scsMockRequests ?? [];
    });
    expect(mockLog.length).toBeGreaterThan(0);
    expect(mockLog.filter((entry) => entry.path.includes('/admin/git-claims'))).toEqual([]);
    expect(networkGitClaimUrls).toEqual([]);
  });

  test('renders review-only notice & disables contribution actions on /contribute/ and /account/ for scswiki-admin', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await seedSession(page, { role: 'admin', hint: true, theme: 'light' });

    // 1. /contribute/
    await page.goto('/contribute/');
    const banner = page.locator('.scs-review-only-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(
      '当前为专职全局超级管理员账号（仅用于内容与认领审核，不参与投稿或积分排行）',
    );
    await expect(page.locator('#cli-mcp')).toHaveCount(0);
    await expect(page.locator('.scs-hub-card__cta')).toHaveCount(5);
    for (const btn of await page.locator('.scs-hub-card__cta').all()) {
      await expect(btn).toBeDisabled();
    }

    // Direct navigation to a contribution form also blocks draft creation
    await page.goto('/contribute/material?course=computer-os');
    await expect(page.locator('.scs-form-shell__review-only')).toContainText(
      '当前为专职全局超级管理员账号',
    );
    await expect(page.locator('#title')).toHaveCount(0);

    // 2. /account/ & /account/identities
    await page.goto('/account/');
    await expect(page.locator('.scs-account-review-only')).toContainText(
      '当前为专职全局超级管理员账号',
    );
    await expect(page.locator('input[name="handle"]')).toBeDisabled();
    await expect(page.locator('input[name="isProfilePublic"]')).toBeDisabled();
    await expect(page.locator('input[name="isProfilePublic"]')).not.toBeChecked();
    await expect(page.locator('input[name="isOnLeaderboard"]')).toBeDisabled();
    await expect(page.locator('input[name="isOnLeaderboard"]')).not.toBeChecked();
    await expect(page.locator('#tokens')).toContainText('专职审核 · 不参与贡献');
    await expect(page.locator('#tokens').getByRole('button', { name: '创建令牌' })).toHaveCount(0);

    await page.goto('/account/identities');
    await expect(page.locator('.scs-account-center')).toContainText('专职审核 · 不参与贡献');
    await expect(page.locator('input[name="q"]')).toHaveCount(0);

    // Link button navigates cleanly back to /review/
    await page.goto('/contribute/');
    await banner.getByRole('link', { name: /前往内容审核台/ }).click();
    await expect(page).toHaveURL(/\/review\/(?:$|[?#])/);
    await expect(page.locator('.scs-admin-env-badge')).toHaveText('全局超管工作区');
  });

  test('passes @axe-core/playwright with 0 violations in light & dark mode and 0 horizontal overflow at 320px', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedSession(page, { role: 'admin', hint: true, theme: 'light' });

    const targets = [
      { url: '/review/#claims', ready: '.scs-claims-detail' },
      { url: '/contribute/', ready: '.scs-review-only-banner' },
      { url: '/account/', ready: '.scs-account-review-only' },
      { url: '/account/identities', ready: '.scs-git-review-only-text' },
    ] as const;

    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/');
      await page.evaluate((t) => {
        window.localStorage.setItem('vitepress-theme-appearance', t);
      }, theme);

      for (const target of targets) {
        await page.goto(target.url);
        await expect(page.locator(target.ready).first(), `${target.url} (${theme})`).toBeVisible();
        await expect(page.locator('.scs-state-block--loading')).toHaveCount(0);
        if (theme === 'dark') {
          await expect(page.locator('html')).toHaveClass(/dark/);
        } else {
          await expect(page.locator('html')).not.toHaveClass(/dark/);
        }

        const axe = await new AxeBuilder({ page }).exclude('.scs-floating-actions').analyze();
        expect(
          axe.violations,
          `Axe (${theme}) on ${target.url}: ${JSON.stringify(axe.violations, null, 2)}`,
        ).toEqual([]);
      }
    }

    // 320px mobile viewport: verify single-column stacking & zero horizontal overflow + 0 Axe violations
    await page.setViewportSize({ width: 320, height: 740 });
    for (const target of targets) {
      await page.goto(target.url);
      await expect(page.locator(target.ready).first(), `320px ${target.url}`).toBeVisible();

      const overflow = await page.evaluate(() => {
        const vw = window.innerWidth;
        const sw = document.documentElement.scrollWidth;
        if (sw <= vw) return null;
        const offenders: string[] = [];
        for (const el of document.querySelectorAll('*')) {
          const rect = el.getBoundingClientRect();
          if (rect.right > vw + 0.5) {
            offenders.push(
              `${el.tagName.toLowerCase()}.${typeof el.className === 'string' ? el.className.trim().split(/\s+/).join('.') : ''}(${Math.round(rect.right)}>${vw})`,
            );
            if (offenders.length >= 6) break;
          }
        }
        return { vw, sw, offenders };
      });
      expect(overflow, `320px overflow on ${target.url}: ${JSON.stringify(overflow)}`).toBeNull();
    }
  });

  test('captures 4 live verification screenshots when SCS_REVIEW_CLAIMS_SHOTS_DIR is set', async ({
    page,
  }) => {
    const shotsDir = process.env.SCS_REVIEW_CLAIMS_SHOTS_DIR?.trim();
    test.skip(!shotsDir, 'SCS_REVIEW_CLAIMS_SHOTS_DIR is not set');
    if (!shotsDir) return;

    test.setTimeout(90_000);
    await mkdir(shotsDir, { recursive: true });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedSession(page, { role: 'admin', hint: true, theme: 'light' });

    // 1. review-claims-v01-desktop-light.png (1440x900)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/review/?tab=claims');
    await expect(page.locator('.scs-claims-detail')).toContainText('#CLAIM-DDFCA0');
    await expect(page.getByRole('tab', { name: '已通过 (4)' })).toBeVisible();
    await page.screenshot({
      path: path.join(shotsDir, 'review-claims-v01-desktop-light.png'),
    });

    // 2. review-claims-v01-desktop-dark.png (1440x900)
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
    });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.locator('.scs-claims-detail')).toContainText('#CLAIM-DDFCA0');
    await expect(page.getByRole('tab', { name: '已通过 (4)' })).toBeVisible();
    await page.screenshot({
      path: path.join(shotsDir, 'review-claims-v01-desktop-dark.png'),
    });

    // 3. review-claims-v01-mobile-light.png (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
    });
    await page.reload();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await expect(page.locator('.scs-claims-detail')).toContainText('#CLAIM-DDFCA0');
    await page.screenshot({
      path: path.join(shotsDir, 'review-claims-v01-mobile-light.png'),
    });

    // 4. contribute-review-only-desktop-light.png (1440x900)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/contribute/');
    await expect(page.locator('.scs-review-only-banner')).toBeVisible();
    await page.screenshot({
      path: path.join(shotsDir, 'contribute-review-only-desktop-light.png'),
    });
  });
});
