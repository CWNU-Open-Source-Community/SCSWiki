import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, '../../../..');
const EXPECTED_AI_INSTALL_PROMPT =
  '请参照 https://scswiki.com/skills/scswiki-contribute/SKILL.md 文件将 SCSWiki MCP 服务和投稿技能安装到本电脑，并引导我完成登录授权。';

type SeedOptions = {
  role: 'anonymous' | 'student' | 'reviewer' | 'admin';
  hint?: boolean;
  theme?: 'light' | 'dark';
};

async function seedSession(page: Page, options: SeedOptions): Promise<void> {
  await page.addInitScript((opts: SeedOptions) => {
    if (window.sessionStorage.getItem('__scs_track_f_seeded') === '1') {
      return;
    }
    window.sessionStorage.setItem('__scs_track_f_seeded', '1');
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

async function completeStepUpDialog(page: Page): Promise<void> {
  const stepUpDialog = page.locator('dialog.scs-stepup-dialog');
  await expect(stepUpDialog).toBeVisible();
  await expect(stepUpDialog).toContainText('验证码已发送至账号绑定邮箱');
  await stepUpDialog.locator('input[name="code"]').fill('123456');
  await stepUpDialog.getByRole('button', { name: '完成验证' }).click();
  await expect(stepUpDialog).not.toBeVisible();
}

test.describe('Track F G8: Device auth, scoped tokens, MCP setup, SKILL.md, review badges, 320px & Axe', () => {
  test('strips ?code= via replaceState, preserves returnTo when signed out, survives reload via sessionStorage, enforces code checkbox & step-up, and approves KKKK-KKKK', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });

    // 1. Signed-out visit strips ?code= immediately while preserving it in returnTo link & sessionStorage
    await seedSession(page, { role: 'anonymous', hint: false, theme: 'light' });
    await page.goto('/account/device?code=KKKK-KKKK');

    await expect(page.locator('.scs-state-block--login')).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
    const storedAnon = await page.evaluate(() => window.sessionStorage.getItem('scs:device-code'));
    expect(storedAnon).toContain('KKKKKKKK');

    const loginAnchorHref = await page
      .locator('.scs-state-block--login a.scs-btn--primary')
      .getAttribute('href');
    expect(loginAnchorHref).toContain(encodeURIComponent('/account/device?code=KKKK-KKKK'));

    // 2. Authenticate as student and visit with ?code=KKKK-KKKK
    await page.evaluate(() => {
      window.localStorage.setItem('scs:mock-role', 'student');
      window.localStorage.setItem('scs:session-hint', '1');
      window.sessionStorage.removeItem('scs:mock-stepup');
    });
    await page.goto('/account/device?code=KKKK-KKKK');

    await expect(page.locator('.scs-device-card')).toContainText('允许这台设备使用你的账号投稿？');
    expect(new URL(page.url()).search).toBe('');

    // Initial focus must land on secondary Deny ("拒绝") button
    const denyBtn = page.getByRole('button', { name: '拒绝' });
    const allowBtn = page.getByRole('button', { name: '允许' });
    await expect(denyBtn).toBeFocused();
    await expect(allowBtn).toBeDisabled();

    // Reload without ?code= in URL: sessionStorage ('scs:device-code') must restore the decision card
    await page.reload();
    await expect(page.locator('.scs-device-card')).toContainText('KKKK-KKKK');
    await expect(page.locator('.scs-device-card')).toContainText('scswiki 0.1.0 · macOS');
    await expect(page.locator('.scs-device-card')).toContainText('以上信息由客户端自行报告');
    await expect(page.locator('.scs-device-card')).toContainText('授权有效期 90 天。');
    await expect(allowBtn).toBeDisabled();

    // Check required code-match checkbox to enable Approve
    await page.getByLabel('终端里显示的是同一个代码').check();
    await expect(allowBtn).toBeEnabled();

    // Clicking Approve triggers Step-Up verification
    await allowBtn.click();
    await completeStepUpDialog(page);

    await expect(page.locator('.scs-device-result')).toContainText('已授权。请回到终端继续。');
    await expect(page.locator('.scs-device-result')).toContainText('可以随时在“我的账号”中撤销。');

    const clearedAfterApprove = await page.evaluate(() =>
      window.sessionStorage.getItem('scs:device-code'),
    );
    expect(clearedAfterApprove).toBeNull();
  });

  test('handles invalid code EEEE-EEEE retry, cross-network warning NNNN-NNNN, deny, and write-scope downgrade', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await seedSession(page, { role: 'student', hint: true, theme: 'light' });

    // 1. Invalid code EEEE-EEEE -> retry button -> manual entry of NNNN-NNNN
    await page.goto('/account/device?code=EEEE-EEEE');
    await expect(page.locator('.scs-device-result')).toContainText(
      '设备代码无效、已过期或已处理，请在终端重新运行 scswiki login。',
    );

    await page.getByRole('button', { name: '输入其他代码' }).click();
    const codeInput = page.locator('input[name="userCode"]');
    await expect(codeInput).toBeVisible();
    await codeInput.fill('nnnn-nnnn');
    await page.getByRole('button', { name: '继续' }).click();

    // 2. Cross-network warning banner on NNNN-NNNN + Deny
    await expect(page.locator('.scs-device-net-warn')).toContainText(
      '这个请求来自另一个网络。如果不是你刚刚在终端发起的，请拒绝。',
    );
    await page.getByRole('button', { name: '拒绝' }).click();
    await expect(page.locator('.scs-device-result')).toContainText(
      '已拒绝。终端不会获得任何权限。',
    );

    // 3. Scope downgrade: uncheck write scope on KKKK-KKKK -> grants read-only token
    await page.goto('/account/device?code=KKKK-KKKK');
    await expect(page.locator('.scs-device-card')).toContainText('KKKK-KKKK');

    const writeScopeCheckbox = page.getByLabel('新建、修改、提交和撤回我的投稿，上传资料文件');
    await expect(writeScopeCheckbox).toBeChecked();
    await writeScopeCheckbox.uncheck();
    await expect(writeScopeCheckbox).not.toBeChecked();

    await page.getByLabel('终端里显示的是同一个代码').check();
    await page.getByRole('button', { name: '允许' }).click();
    await completeStepUpDialog(page);
    await expect(page.locator('.scs-device-result')).toContainText('已授权。请回到终端继续。');
  });

  test('manages tokens on /account/#tokens: create with step-up, one-time reveal gone after close, revoke, collapsed history, 404 rollout fallback, and token-free MCP tabs', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await seedSession(page, { role: 'student', hint: true, theme: 'light' });

    await page.goto('/account/#tokens');
    const tokensSection = page.locator('#tokens');
    await expect(tokensSection).toBeVisible();
    await expect(tokensSection).toContainText('命令行与 AI 工具');
    await expect(tokensSection.getByTestId('active-token-quota')).toHaveText('有效令牌 3 / 10');

    // Password help text updated per §4.2
    await expect(page.locator('.scs-account-center')).toContainText(
      '修改密码会退出其他设备，并撤销所有令牌。',
    );

    // Collapsed <details> for expired & revoked tokens is closed initially
    const historyDetails = tokensSection.locator('details.scs-token-inactive');
    await expect(historyDetails).toBeVisible();
    expect(await historyDetails.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    await historyDetails.locator('summary').click();
    await expect(historyDetails).toContainText('已撤销');
    await expect(historyDetails).toContainText('已过期');

    // Create manual token -> check no-expiry warning -> submit via step-up -> one-time reveal
    await tokensSection.getByRole('button', { name: '创建令牌' }).click();
    const createForm = tokensSection.locator('form.scs-token-create-form');
    await expect(createForm).toBeVisible();
    await expect(createForm).toContainText('npx -y scswiki login');

    await createForm.locator('select[name="tokenExpiry"]').selectOption('never');
    await expect(createForm).toContainText('泄露后会一直有效，建议设置有效期');
    await createForm.locator('select[name="tokenExpiry"]').selectOption('90');

    await createForm.locator('input[name="tokenName"]').fill('无头服务器自动构建');
    await createForm.getByRole('button', { name: '生成令牌' }).click();
    await completeStepUpDialog(page);

    const revealRegion = tokensSection.locator('.scs-token-reveal');
    await expect(revealRegion).toBeVisible();
    await expect(revealRegion).toContainText('关闭后无法再次查看');
    const plaintextValue = await revealRegion.locator('input').inputValue();
    expect(plaintextValue).toMatch(/^scs_pat_[A-Za-z0-9_-]{43}$/);
    await expect(tokensSection.getByTestId('active-token-quota')).toHaveText('有效令牌 4 / 10');

    // Verify plaintext never leaked to storage or URL, and McpSetupPanel never contains a token
    const storageDump = await page.evaluate(() => ({
      local: JSON.stringify(window.localStorage),
      session: JSON.stringify(window.sessionStorage),
      href: window.location.href,
    }));
    expect(storageDump.local).not.toContain('scs_pat_');
    expect(storageDump.session).not.toContain('scs_pat_');
    expect(storageDump.href).not.toContain('scs_pat_');

    const mcpCard = tokensSection.locator('.scs-mcp-card');
    await expect(mcpCard).toContainText('AI 客户端与终端接入');
    await expect(mcpCard).toContainText(
      '直接复制安装提示词发给 AI 自动配置，或在终端运行下方命令手动接入。',
    );
    await expect(mcpCard).toContainText('1. 安装与登录（只需一次）');
    await expect(mcpCard).toContainText(
      'claude mcp add -s user --transport stdio scswiki -- npx -y scswiki mcp',
    );
    await expect(mcpCard.locator('.scs-mcp-skill__link')).toContainText(
      '给 AI 助手的安装与投稿说明（SKILL.md）',
    );
    await expect(mcpCard.locator('.scs-mcp-skill__link')).toHaveAttribute(
      'href',
      '/skills/scswiki-contribute/SKILL.md',
    );

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const installPromptBtn = mcpCard.locator('.scs-mcp-skill__btn');
    await expect(installPromptBtn).toHaveText('复制 AI 安装提示词');
    const installBtnRadius = await installPromptBtn.evaluate((el) =>
      Number.parseFloat(window.getComputedStyle(el).borderTopLeftRadius),
    );
    expect(installBtnRadius).toBe(6);
    await installPromptBtn.click();
    await expect(installPromptBtn).toHaveText('已复制安装提示词');
    await expect(mcpCard.locator('[role="status"]')).toContainText('已复制安装提示词');
    const copiedInstallPrompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedInstallPrompt).toBe(EXPECTED_AI_INSTALL_PROMPT);

    // Verify flush top & bottom outer borders between left & right cards on desktop (>= 960px)
    const cardAlignment = await tokensSection.evaluate((section) => {
      const left = section.querySelector('.scs-tokens-card')?.getBoundingClientRect();
      const right = section.querySelector('.scs-mcp-card')?.getBoundingClientRect();
      if (!left || !right) return null;
      return {
        topDiff: Math.abs(left.top - right.top),
        bottomDiff: Math.abs(left.bottom - right.bottom),
      };
    });
    expect(cardAlignment).not.toBeNull();
    expect(cardAlignment!.topDiff).toBeLessThanOrEqual(1);
    expect(cardAlignment!.bottomDiff).toBeLessThanOrEqual(1);

    for (const tabBtn of await mcpCard.locator('.scs-mcp-tablist [role="tab"]').all()) {
      await tabBtn.click();
      const mcpText = await mcpCard.innerText();
      expect(mcpText).toContain('npx -y scswiki login');
      expect(mcpText).not.toContain('scs_pat_');
    }

    // Section 2: 5 scenario prompt pills/tabs switching cleanly
    await expect(mcpCard).toContainText('2. 提示词示例（直接复制发给 AI）');
    const promptTabs = mcpCard.locator('.scs-mcp-prompt-tablist [role="tab"]');
    await expect(promptTabs).toHaveCount(5);
    const expectedPromptSnippets = [
      '~/Desktop/操作系统期末考点.pdf',
      '新生作息生活',
      '计算机学院缓考申请流程',
      'https://compiler.educg.net/',
      'changes_requested',
    ];
    for (let idx = 0; idx < expectedPromptSnippets.length; idx += 1) {
      await promptTabs.nth(idx).click();
      await expect(mcpCard).toContainText(expectedPromptSnippets[idx]!);
      expect(await mcpCard.innerText()).not.toContain('scs_pat_');
    }
    await expect(mcpCard.locator('.scs-mcp-prompt-foot__link')).toHaveAttribute(
      'href',
      '/about/contribute#使用-ai-助手或命令行快速投稿',
    );

    // Closing the reveal banner permanently removes the plaintext token
    await revealRegion.getByRole('button', { name: '关闭' }).click();
    await expect(revealRegion).toHaveCount(0);
    expect(await page.content()).not.toContain(plaintextValue);

    // Revoke the newly created token via ConfirmDialog
    await tokensSection.getByRole('button', { name: '撤销 无头服务器自动构建' }).click();
    const confirmDialog = page.getByRole('dialog', { name: '确认撤销访问令牌' });
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole('button', { name: '确认撤销' }).click();
    await expect(confirmDialog).not.toBeVisible();
    await expect(tokensSection.getByTestId('active-token-quota')).toHaveText('有效令牌 3 / 10');

    // F3 Pre-deploy 404 fallback on GET /me/tokens
    await page.goto('/account/?mock=tokens404#tokens');
    await expect(page.locator('#tokens')).toContainText('该功能正在上线，请稍后再来。');
    await expect(page.locator('#tokens [role="alert"]')).toHaveCount(0);
  });

  test('serves /skills/scswiki-contribute/SKILL.md, renders signed-out /contribute/ CLI card, and displays [CLI]/[MCP] badges + MCP touch callout', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });

    // 1. /skills/scswiki-contribute/SKILL.md HTTP 200 & byte-for-byte parity with packages/cli
    const skillRes = await page.request.get('/skills/scswiki-contribute/SKILL.md');
    expect(skillRes.status()).toBe(200);
    expect(skillRes.headers()['content-type']).toContain('text/markdown');
    const skillRaw = await skillRes.body();
    const cliSkillRaw = await readFile(
      path.join(repoRoot, 'packages/cli/skills/scswiki-contribute/SKILL.md'),
    );
    expect(Buffer.compare(skillRaw, cliSkillRaw)).toBe(0);
    const skillBody = skillRaw.toString('utf8');
    expect(skillBody).toContain('name: scswiki-contribute');
    expect(skillBody).toContain('## 安装与配置（首次接入）');
    expect(skillBody).toContain('claude mcp add -s user');
    expect(skillBody).toContain('codex mcp add');
    expect(skillBody).toContain('mcpServers');
    expect(skillBody).toContain('"command": "cmd"');
    expect(skillBody).toContain('"/c"');
    expect(skillBody).toContain('npx -y scswiki login');

    // 2. Signed-out /contribute/ card & details + one-click AI install prompt copy
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await seedSession(page, { role: 'anonymous', hint: false, theme: 'light' });
    await page.goto('/contribute/');
    const hubCliCard = page.locator('#cli-mcp');
    await expect(hubCliCard).toBeVisible();
    await expect(hubCliCard).toContainText('用命令行或 AI 助手投稿');
    await expect(hubCliCard).toContainText('npx -y scswiki login');

    const setupDetails = hubCliCard.locator('details.scs-hub-cli__details');
    expect(await setupDetails.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    await setupDetails.locator('summary').click();
    await expect(hubCliCard.locator('.scs-mcp-setup')).toBeVisible();
    await expect(hubCliCard.locator('.scs-mcp-skill__link')).toContainText(
      '给 AI 助手的安装与投稿说明（SKILL.md）',
    );
    const hubInstallBtn = hubCliCard.locator('.scs-mcp-skill__btn');
    await expect(hubInstallBtn).toHaveText('复制 AI 安装提示词');
    await hubInstallBtn.click();
    await expect(hubInstallBtn).toHaveText('已复制安装提示词');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      EXPECTED_AI_INSTALL_PROMPT,
    );

    // 3. Reviewer console [MCP] and [CLI] sharp 0-2px badges + visible MCP touch hint
    await page.evaluate(() => {
      window.localStorage.setItem('scs:mock-role', 'reviewer');
      window.localStorage.setItem('scs:session-hint', '1');
    });
    await page.goto('/review/item?id=3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e02');
    await expect(page.locator('.scs-admin-queue')).toContainText('[MCP]');
    await expect(page.locator('.scs-admin-queue')).toContainText('[CLI]');
    await expect(page.locator('.scs-review-head__badges')).toContainText('[MCP]');

    const mcpHint = page.locator('.scs-review-mcp-hint');
    await expect(mcpHint).toBeVisible();
    await expect(mcpHint).toContainText('经 AI 助手提交或修改，请重点核对事实与来源');

    const mcpBadgeRadius = await page
      .locator('.scs-review-head__badges .scs-tag--indigo')
      .first()
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).borderTopLeftRadius));
    expect(mcpBadgeRadius).toBeLessThanOrEqual(2);

    // 4. Author ContributionView sees [MCP] & [CLI], public page shows neither
    await page.evaluate(() => {
      window.localStorage.setItem('scs:mock-role', 'student');
      window.localStorage.setItem('scs:session-hint', '1');
    });
    await page.goto('/account/contribution?id=3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e02');
    await expect(page.locator('.scs-sub-row__badges')).toContainText('[MCP]');

    await page.goto('/account/contribution?id=3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e03');
    await expect(page.locator('.scs-sub-row__badges')).toContainText('[CLI]');

    await page.goto('/services/transfer-major');
    await expect(page.locator('h1')).toBeVisible();
    expect(await page.locator('main').innerText()).not.toContain('[MCP]');
  });

  test('passes 320px zero horizontal overflow, keyboard navigation, dark mode, and 0 Axe violations across new views', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedSession(page, { role: 'student', hint: true, theme: 'dark' });

    const mobileRoutes = [
      ['/account/device', 'input[name="userCode"]'],
      ['/account/device?code=NNNN-NNNN', '.scs-device-net-warn'],
      ['/account/#tokens', '#tokens'],
      ['/contribute/', '#cli-mcp'],
      ['/about/contribute', 'h1'],
    ] as const;

    await page.setViewportSize({ width: 320, height: 740 });
    for (const [url, content] of mobileRoutes) {
      await page.goto(url);
      // An unrendered page has no loading block either, so wait for the view itself.
      await expect(page.locator(content)).toBeVisible();
      await expect(page).toHaveTitle(/SCSWiki/);
      await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(page.locator('.scs-state-block--loading')).toHaveCount(0);

      if (url === '/contribute/') {
        await page.locator('#cli-mcp details.scs-hub-cli__details summary').click();
      }
      if (url === '/account/#tokens') {
        await page.locator('#tokens').getByRole('button', { name: '创建令牌' }).click();
      }

      const overflowDebug = await page.evaluate(() => {
        const vw = window.innerWidth;
        const sw = document.documentElement.scrollWidth;
        if (sw <= vw) return null;
        const offenders: string[] = [];
        for (const el of document.querySelectorAll('*')) {
          const rect = el.getBoundingClientRect();
          if (rect.right > vw + 0.5) {
            offenders.push(
              `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}(${Math.round(rect.right)}>${vw})`,
            );
            if (offenders.length >= 6) break;
          }
        }
        return { vw, sw, offenders };
      });
      expect(
        overflowDebug,
        `320px overflow on ${url}: ${JSON.stringify(overflowDebug)}`,
      ).toBeNull();

      const axeReport = await new AxeBuilder({ page }).analyze();
      const severe = axeReport.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(severe, `Axe dark 320px on ${url}: ${JSON.stringify(severe)}`).toEqual([]);
    }

    // Desktop light Axe check on /account/device?code=KKKK-KKKK and /account/#tokens
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
    });

    await page.goto('/account/device?code=KKKK-KKKK');
    await expect(page.locator('.scs-device-card')).toContainText('KKKK-KKKK');
    // Keyboard check: Space on checkbox via Tab navigation
    const confirmBox = page.getByLabel('终端里显示的是同一个代码');
    await confirmBox.focus();
    await page.keyboard.press('Space');
    await expect(confirmBox).toBeChecked();
    // Checking the box enables 允许, which fades to its final colours. Measure those.
    await expect(page.getByRole('button', { name: '允许', exact: true })).toBeEnabled();
    await page.waitForFunction(
      () => !document.getAnimations().some((animation) => animation instanceof CSSTransition),
    );

    const deviceAxe = await new AxeBuilder({ page }).exclude('.scs-floating-actions').analyze();
    expect(deviceAxe.violations).toEqual([]);

    await page.goto('/account/#tokens');
    await expect(page.locator('#tokens')).toContainText('命令行与 AI 工具');
    // Keyboard ArrowRight navigation on McpSetupPanel setup & prompt tablists
    const firstMcpTab = page.locator('#tokens .scs-mcp-tablist [role="tab"]').first();
    await firstMcpTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#tokens .scs-mcp-tablist [role="tab"]').nth(1)).toHaveAttribute(
      'aria-selected',
      'true',
    );

    const firstPromptTab = page.locator('#tokens .scs-mcp-prompt-tablist [role="tab"]').first();
    await firstPromptTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(
      page.locator('#tokens .scs-mcp-prompt-tablist [role="tab"]').nth(1),
    ).toHaveAttribute('aria-selected', 'true');

    const tokensAxe = await new AxeBuilder({ page }).exclude('.scs-floating-actions').analyze();
    expect(tokensAxe.violations).toEqual([]);

    // Also verify desktop dark mode 0 Axe violations on /account/#tokens and /contribute/
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
    });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.locator('#tokens')).toContainText('复制 AI 安装提示词');
    const tokensDarkAxe = await new AxeBuilder({ page }).exclude('.scs-floating-actions').analyze();
    expect(tokensDarkAxe.violations).toEqual([]);

    await page.goto('/contribute/');
    await page.locator('#cli-mcp details.scs-hub-cli__details summary').click();
    await expect(page.locator('#cli-mcp .scs-mcp-setup')).toBeVisible();
    const hubDarkAxe = await new AxeBuilder({ page }).exclude('.scs-floating-actions').analyze();
    expect(hubDarkAxe.violations).toEqual([]);

    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
    });
    await page.goto('/account/#tokens');
    await expect(page.locator('#tokens')).toContainText('复制 AI 安装提示词');

    // Navigate via McpSetupPanel "查看完整图文教程 →" anchor link to /about/contribute
    await page.locator('#tokens .scs-mcp-prompt-foot__link').click();
    await expect(page).toHaveURL(/\/about\/contribute#/);
    const aiSectionHeading = page.locator('h2#使用-ai-助手或命令行快速投稿');
    await expect(aiSectionHeading).toBeVisible();

    const contributeMainText = await page.locator('main').innerText();
    expect(contributeMainText).toContain('两种投稿方式速览');
    expect(contributeMainText).toContain('在网页投稿中心直接提交');
    expect(contributeMainText).toContain('使用 AI 助手或命令行快速投稿');
    expect(contributeMainText).toContain('复制 AI 安装提示词');
    expect(contributeMainText).toContain(EXPECTED_AI_INSTALL_PROMPT);
    expect(contributeMainText).toContain('npx -y scswiki login');
    expect(contributeMainText).toContain('claude mcp add -s user');
    expect(contributeMainText).not.toContain('Create fork');
    expect(contributeMainText).not.toContain('Pull Request');
    expect(contributeMainText).not.toContain('git clone');
    expect(contributeMainText).not.toContain('git push');

    const contributeAxe = await new AxeBuilder({ page }).exclude('.scs-floating-actions').analyze();
    expect(contributeAxe.violations).toEqual([]);
  });

  test('captures v03 live visual verification screenshots when SCS_V03_SHOTS_DIR is set', async ({
    page,
  }) => {
    const shotsDir = process.env.SCS_V03_SHOTS_DIR?.trim();
    test.skip(!shotsDir, 'SCS_V03_SHOTS_DIR is not set');
    if (!shotsDir) return;

    test.setTimeout(120_000);
    await mkdir(shotsDir, { recursive: true });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedSession(page, { role: 'student', hint: true, theme: 'light' });

    // 1. account-tokens-v03-desktop-light.png (1440x900)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/account/#tokens');
    const tokensSection = page.locator('#tokens');
    await expect(tokensSection).toContainText('AI 客户端与终端接入');
    await expect(tokensSection).toContainText('复制 AI 安装提示词');
    await expect(tokensSection.getByTestId('active-token-quota')).toHaveText('有效令牌 3 / 10');
    await expect(tokensSection.locator('.scs-token-list').first()).toBeVisible();
    await tokensSection.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-v03-desktop-light.png'),
    });

    // 2. account-tokens-v03-desktop-dark.png (1440x900)
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
    });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(tokensSection).toContainText('AI 客户端与终端接入');
    await expect(tokensSection).toContainText('复制 AI 安装提示词');
    await expect(tokensSection.getByTestId('active-token-quota')).toHaveText('有效令牌 3 / 10');
    await expect(tokensSection.locator('.scs-token-list').first()).toBeVisible();
    await tokensSection.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-v03-desktop-dark.png'),
    });

    // 3. account-tokens-v03-mobile-light.png (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
    });
    await page.reload();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await expect(tokensSection.locator('.scs-mcp-card')).toBeVisible();
    await tokensSection.locator('.scs-mcp-card').evaluate((el) => {
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-v03-mobile-light.png'),
    });

    // 4. contribute-hub-v03-desktop-light.png (1440x900, #cli-mcp expanded)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/contribute/');
    await expect(page.locator('#scs-air')).toContainText('林知行');
    const hubCliCard = page.locator('#cli-mcp');
    await expect(hubCliCard).toBeVisible();
    await hubCliCard.locator('details.scs-hub-cli__details summary').click();
    await expect(hubCliCard.locator('.scs-mcp-setup')).toBeVisible();
    await expect(hubCliCard).toContainText('复制 AI 安装提示词');
    await hubCliCard.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'contribute-hub-v03-desktop-light.png'),
    });
  });

  test('captures v02 live visual verification screenshots when SCS_V02_SHOTS_DIR is set', async ({
    page,
  }) => {
    const shotsDir = process.env.SCS_V02_SHOTS_DIR?.trim();
    test.skip(!shotsDir, 'SCS_V02_SHOTS_DIR is not set');
    if (!shotsDir) return;

    test.setTimeout(120_000);
    await mkdir(shotsDir, { recursive: true });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedSession(page, { role: 'student', hint: true, theme: 'light' });

    // 1. account-tokens-v02-desktop-light.png (1440x900)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/account/#tokens');
    const tokensSection = page.locator('#tokens');
    await expect(tokensSection).toContainText('AI 客户端与终端接入');
    await expect(tokensSection.getByTestId('active-token-quota')).toHaveText('有效令牌 3 / 10');
    await expect(tokensSection.locator('.scs-token-list').first()).toBeVisible();
    await tokensSection.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-v02-desktop-light.png'),
    });

    // 2. account-tokens-v02-desktop-dark.png (1440x900)
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
    });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(tokensSection).toContainText('AI 客户端与终端接入');
    await expect(tokensSection.getByTestId('active-token-quota')).toHaveText('有效令牌 3 / 10');
    await expect(tokensSection.locator('.scs-token-list').first()).toBeVisible();
    await tokensSection.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-v02-desktop-dark.png'),
    });

    // 3. account-tokens-v02-mobile-light.png (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
    });
    await page.reload();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await expect(tokensSection.locator('.scs-mcp-card')).toBeVisible();
    await tokensSection.locator('.scs-mcp-card').evaluate((el) => {
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-v02-mobile-light.png'),
    });

    // 4. contribute-hub-v02-desktop-light.png (1440x900, with #cli-mcp expanded)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/contribute/');
    const hubCliCard = page.locator('#cli-mcp');
    await expect(hubCliCard).toBeVisible();
    await hubCliCard.locator('details.scs-hub-cli__details summary').click();
    await expect(hubCliCard.locator('.scs-mcp-setup')).toBeVisible();
    await hubCliCard.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'contribute-hub-v02-desktop-light.png'),
    });

    // 5. about-contribute-v02-desktop-light.png (1440x900)
    await page.goto('/about/contribute');
    await expect(page.locator('h1')).toContainText('如何贡献');
    await page.screenshot({
      path: path.join(shotsDir, 'about-contribute-v02-desktop-light.png'),
    });
  });

  test('captures Track F live visual verification screenshots when SCS_TRACK_F_SHOTS_DIR is set', async ({
    page,
  }) => {
    const shotsDir = process.env.SCS_TRACK_F_SHOTS_DIR?.trim();
    test.skip(!shotsDir, 'SCS_TRACK_F_SHOTS_DIR is not set');
    if (!shotsDir) return;

    test.setTimeout(120_000);
    await mkdir(shotsDir, { recursive: true });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedSession(page, { role: 'student', hint: true, theme: 'light' });

    // 1. /account/device KKKK-KKKK desktop 1440x900 light
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/account/device?code=KKKK-KKKK');
    await expect(page.locator('.scs-device-card')).toContainText('KKKK-KKKK');
    await page.screenshot({
      path: path.join(shotsDir, 'device-auth-kkkk-desktop-light.png'),
    });

    // 2. /account/device NNNN-NNNN (cross-network warning) desktop 1440x900 light
    await page.goto('/account/device?code=NNNN-NNNN');
    await expect(page.locator('.scs-device-net-warn')).toBeVisible();
    await page.screenshot({
      path: path.join(shotsDir, 'device-auth-nnnn-desktop-light.png'),
    });

    // 3. /account/device KKKK-KKKK mobile 390x844 light
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/account/device?code=KKKK-KKKK');
    await expect(page.locator('.scs-device-card')).toContainText('KKKK-KKKK');
    await page.screenshot({
      path: path.join(shotsDir, 'device-auth-kkkk-mobile-light.png'),
      fullPage: true,
    });

    // 4. /account/device KKKK-KKKK desktop 1440x900 dark
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
    });
    await page.goto('/account/device?code=KKKK-KKKK');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.locator('.scs-device-card')).toContainText('KKKK-KKKK');
    await page.screenshot({
      path: path.join(shotsDir, 'device-auth-kkkk-desktop-dark.png'),
    });

    // 5. /account/#tokens desktop 1440x900 light (with one-time reveal + McpSetupPanel JSON tab)
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
    });
    await page.goto('/account/#tokens');
    const tokensSection = page.locator('#tokens');
    await expect(tokensSection).toContainText('命令行与 AI 工具');
    await tokensSection.getByRole('button', { name: '创建令牌' }).click();
    await tokensSection.locator('input[name="tokenName"]').fill('Cursor 本地 MCP 服务');
    await tokensSection.getByRole('button', { name: '生成令牌' }).click();
    await completeStepUpDialog(page);
    await expect(tokensSection.locator('.scs-token-reveal')).toBeVisible();
    await tokensSection.locator('[role="tab"]').nth(2).click();
    await tokensSection.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-desktop-light.png'),
    });

    // 6. /account/#tokens mobile 390x844 light
    await page.setViewportSize({ width: 390, height: 844 });
    await tokensSection.evaluate((el) => {
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-mobile-light.png'),
    });

    // 7. /account/#tokens desktop 1440x900 dark (step-up is still fresh within 10m window!)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
    });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(tokensSection).toContainText('命令行与 AI 工具');
    await tokensSection.getByRole('button', { name: '创建令牌' }).click();
    await tokensSection.locator('input[name="tokenName"]').fill('Cursor 本地 MCP 服务');
    await tokensSection.getByRole('button', { name: '生成令牌' }).click();
    await expect(tokensSection.locator('.scs-token-reveal')).toBeVisible();
    await tokensSection.locator('[role="tab"]').nth(2).click();
    await tokensSection.evaluate((el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({
      path: path.join(shotsDir, 'account-tokens-desktop-dark.png'),
    });

    // 8. /review/ item with [MCP] & [CLI] badges + MCP touch hint
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
      window.localStorage.setItem('scs:mock-role', 'reviewer');
    });
    await page.goto('/review/item?id=3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e02');
    await expect(page.locator('.scs-review-mcp-hint')).toBeVisible();
    await page.screenshot({
      path: path.join(shotsDir, 'review-mcp-badges-desktop-light.png'),
    });
  });
});
