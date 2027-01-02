import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const ARM64_APK_URL = 'https://files.scswiki.com/public/app/scswiki-v1.0.2-arm64-v8a.apk';
const UNIVERSAL_APK_URL = 'https://files.scswiki.com/public/app/scswiki-v1.0.2.apk';

test.describe('Homepage v02 Seamless Mobile App Showcase & Cloud Direct-Download Strip', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });

  test('renders top nav item, hero dual capsules, QR modal dialog lifecycle, and seamless #F3F6FA band with zero GitHub APK links', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.goto('/');
    await expect(page.locator('#scs-air')).toBeVisible();

    const lightHomeAxe = await new AxeBuilder({ page }).analyze();
    expect(
      lightHomeAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    // 1. Top nav item right after 学院师资 -> /#mobile-app
    const navLinks = page.locator('#air-topics a');
    await expect(navLinks.first()).toBeVisible();
    const navTexts = await navLinks.allInnerTexts();
    const facultyIdx = navTexts.indexOf('学院师资');
    expect(facultyIdx).toBeGreaterThanOrEqual(0);
    expect(navTexts[facultyIdx + 1]).toBe('手机 App');
    await expect(navLinks.nth(facultyIdx + 1)).toHaveAttribute('href', '/#mobile-app');

    // 2. Hero dual-capsule row metrics: equal height, 8px gap, 24px top margin from search bar
    const searchPill = page.locator('.air-launch');
    const heroPrimary = page.locator('.air-hero-app a.air-app-pill--primary');
    const heroQrTrigger = page.locator('.air-hero-app button.air-app-pill--secondary');

    await expect(heroPrimary).toBeVisible();
    await expect(heroPrimary).toContainText('下载手机版 App (27 MB)');
    await expect(heroPrimary).toHaveAttribute('href', ARM64_APK_URL);
    await expect(heroQrTrigger).toHaveText('扫码安装');

    const searchBox = (await searchPill.boundingBox())!;
    const primaryBox = (await heroPrimary.boundingBox())!;
    const secondaryBox = (await heroQrTrigger.boundingBox())!;

    expect(Math.round(primaryBox.y - (searchBox.y + searchBox.height))).toBe(24);
    expect(Math.round(secondaryBox.x - (primaryBox.x + primaryBox.width))).toBe(8);
    expect(Math.abs(primaryBox.height - secondaryBox.height)).toBeLessThanOrEqual(0.5);
    expect(Math.round(primaryBox.height)).toBeGreaterThanOrEqual(40);

    // 2b. Official SCSWiki QQ Group entry restored on homepage: 1036399266 + direct join link + 1-click copy
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const heroQq = page.locator('.air-hero-qq');
    await expect(heroQq).toBeVisible();
    await expect(heroQq).toContainText('官方交流 QQ 群');
    await expect(heroQq.locator('.air-hero-qq__number')).toHaveText('1036399266');
    const heroQqJoin = heroQq.locator('a.air-hero-qq__action');
    await expect(heroQqJoin).toHaveAttribute('href', 'https://qm.qq.com/q/GKen4KYYaC');
    await expect(heroQqJoin).toContainText('一键加群');
    const heroQqCopy = heroQq.locator('button.air-hero-qq__copy');
    await heroQqCopy.click();
    await expect(heroQqCopy).toHaveAttribute('data-copied', '');
    await expect(heroQq.locator('.air-hero-qq__tip')).toContainText('已复制 1036399266');
    const copiedText = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedText).toBe('1036399266');

    // 3. Lower seamless #F3F6FA band: zero card cutout, matching background & left/right container rails
    const band = page.locator('#mobile-app');
    await expect(band).toBeVisible();
    await expect(band.locator('h2')).toHaveText('SCSWiki 手机版');
    await expect(band).toContainText('Android v1.0.2 · 云服务器高速直连，免开浏览器随身秒查');
    await expect(band).toContainText('年级×专业定制');
    await expect(band).toContainText('匹配培养方案与核心课');
    await expect(band).toContainText('试卷在线直开');
    await expect(band).toContainText('142 篇离线秒搜 · 按需下载');
    await expect(band).toContainText('AI 随身快问');
    await expect(band).toContainText('自带专业背景 · 直达出处');

    const bandPrimary = band.locator('.air-mobile-app__primary');
    const bandFallback = band.locator('.air-mobile-app__fallback');
    await expect(bandPrimary).toContainText('极速直连 APK (27 MB)');
    await expect(bandPrimary).toHaveAttribute('href', ARM64_APK_URL);
    await expect(bandFallback).toHaveText('全架构兼容包 76 MB');
    await expect(bandFallback).toHaveAttribute('href', UNIVERSAL_APK_URL);
    await expect(band.locator('.air-mobile-app__qr-svg path')).toBeVisible();
    await expect(band.locator('.air-mobile-app__qr-label')).toHaveText('扫码直下');

    const alignmentMetrics = await page.evaluate(() => {
      const dock = document.querySelector('.air-dock')!;
      const appBand = document.getElementById('mobile-app')!;
      const appInner = appBand.querySelector('.air-mobile-app__inner')!;
      const credits = document.querySelector('.air-credits')!;
      const creditsInner = credits.querySelector('.air-wrap')!;

      const dockBg = getComputedStyle(dock).backgroundColor;
      const appBg = getComputedStyle(appBand).backgroundColor;
      const creditsBg = getComputedStyle(credits).backgroundColor;
      const appInnerStyle = getComputedStyle(appInner);

      const appRect = appInner.getBoundingClientRect();
      const creditsRect = creditsInner.getBoundingClientRect();

      return {
        dockBg,
        appBg,
        creditsBg,
        innerBg: appInnerStyle.backgroundColor,
        innerShadow: appInnerStyle.boxShadow,
        leftDelta: Math.abs(appRect.left - creditsRect.left),
        rightDelta: Math.abs(appRect.right - creditsRect.right),
      };
    });

    expect(alignmentMetrics.appBg).toBe('rgb(243, 246, 250)');
    expect(alignmentMetrics.dockBg).toBe(alignmentMetrics.appBg);
    expect(alignmentMetrics.creditsBg).toBe(alignmentMetrics.appBg);
    expect(alignmentMetrics.innerBg).toBe('rgba(0, 0, 0, 0)');
    expect(alignmentMetrics.innerShadow).toBe('none');
    expect(alignmentMetrics.leftDelta).toBeLessThanOrEqual(1);
    expect(alignmentMetrics.rightDelta).toBeLessThanOrEqual(1);

    // Zero GitHub APK download links anywhere on the homepage
    const apkHrefs = await page
      .locator('a[href$=".apk"], #mobile-app a, .air-hero-app a, dialog.scs-app-qr-dialog a')
      .evaluateAll((els) => els.map((el) => (el as HTMLAnchorElement).href));
    expect(apkHrefs.length).toBeGreaterThanOrEqual(4);
    for (const href of apkHrefs) {
      expect(href.toLowerCase()).not.toContain('github.com');
    }

    // 4. QR Install Modal Dialog: open, close via Esc (focus returns), close via ✕, close via backdrop, fallback #mobile-app jump
    const qrDialog = page.locator('dialog.scs-app-qr-dialog');
    await expect(qrDialog).toBeHidden();

    // Open & close via Escape -> focus returns to trigger
    await heroQrTrigger.click();
    await expect(qrDialog).toBeVisible();
    await expect(qrDialog).toContainText('手机浏览器或相机扫码直连下载');
    await expect(qrDialog).toContainText('Android v1.0.2 · 推荐安装包 27 MB · 云服务器直连');
    await expect(qrDialog.locator('.scs-app-qr-dialog__primary')).toHaveAttribute(
      'href',
      ARM64_APK_URL,
    );

    // Verify /mobile-bundle/v1/app-release.json endpoint matches homepage links
    const releaseResp = await page.request.get('/mobile-bundle/v1/app-release.json');
    expect(releaseResp.status()).toBe(200);
    expect(releaseResp.headers()['content-type']).toContain('application/json');
    const releaseJson = (await releaseResp.json()) as {
      version: string;
      buildNumber: number;
      android: {
        arm64: { url: string; bytes: number; sha256: string };
        universal: { url: string; bytes: number; sha256: string };
      };
    };
    expect(releaseJson.version).toBe('1.0.2');
    expect(releaseJson.buildNumber).toBe(3);
    expect(releaseJson.android.arm64.url).toBe(ARM64_APK_URL);
    expect(releaseJson.android.arm64.bytes).toBe(28354899);
    expect(releaseJson.android.arm64.sha256).toBe(
      '8ba9a3dfe71fc4e6c21e9eb8698795487eaaf695b77bce97a21b34c5c4ab9285',
    );
    expect(releaseJson.android.universal.url).toBe(UNIVERSAL_APK_URL);
    expect(releaseJson.android.universal.bytes).toBe(80161505);
    expect(releaseJson.android.universal.sha256).toBe(
      '02f60e2e69c8e5fb03792402294e1f5104398765dbbf65e1f07671fcd82e9968',
    );
    await page.keyboard.press('Escape');
    await expect(qrDialog).toBeHidden();
    await expect(heroQrTrigger).toBeFocused();

    // Open & close via ✕ button -> focus returns to trigger
    await heroQrTrigger.click();
    await expect(qrDialog).toBeVisible();
    await qrDialog.locator('.scs-app-qr-dialog__close').click();
    await expect(qrDialog).toBeHidden();
    await expect(heroQrTrigger).toBeFocused();

    // Open & close via outside backdrop click
    await heroQrTrigger.click();
    await expect(qrDialog).toBeVisible();
    await page.mouse.click(16, 16);
    await expect(qrDialog).toBeHidden();

    // Open & click fallback link to #mobile-app
    await heroQrTrigger.click();
    await expect(qrDialog).toBeVisible();
    await qrDialog.locator('.scs-app-qr-dialog__fallback').click();
    await expect(qrDialog).toBeHidden();
    await expect.poll(() => new URL(page.url()).hash).toBe('#mobile-app');
  });

  test('navigates smoothly from an inner reader page via top-bar 手机 App link to /#mobile-app', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/start/faq');
    await expect(page.locator('h1')).toContainText('新生常见问题');

    await page.locator('#air-topics a', { hasText: '手机 App' }).click();
    await expect(page).toHaveURL(/\/#mobile-app$/);
    await expect(page.locator('#mobile-app')).toBeInViewport();
  });

  test('reflows cleanly with zero horizontal scroll across desktop, tablet, mobile (375/320px), and 200% zoom, and passes Axe in light & dark mode', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('#scs-air')).toBeVisible();

    const lightHomeAxe = await new AxeBuilder({ page }).analyze();
    expect(
      lightHomeAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    for (const [width, height] of [
      [1440, 1200],
      [1024, 800],
      [768, 1024],
      [375, 812],
      [320, 680],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator('#mobile-app')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `viewport ${width}x${height}`).toBeLessThanOrEqual(0);
    }

    // Verify mobile < 768px stacking order: left intro -> 3 features -> full-width 48px primary download CTA
    await page.setViewportSize({ width: 375, height: 812 });
    const mobileStack = await page.evaluate(() => {
      const inner = document.querySelector('.air-mobile-app__inner')!.getBoundingClientRect();
      const intro = document.querySelector('.air-mobile-app__intro')!.getBoundingClientRect();
      const feats = document.querySelector('.air-mobile-app__features')!.getBoundingClientRect();
      const cta = document.querySelector('.air-mobile-app__primary')!.getBoundingClientRect();
      return {
        introTop: intro.top,
        featsTop: feats.top,
        ctaTop: cta.top,
        ctaHeight: Math.round(cta.height),
        ctaWidthDelta: Math.abs(cta.width - inner.width),
      };
    });
    expect(mobileStack.introTop).toBeLessThan(mobileStack.featsTop);
    expect(mobileStack.featsTop).toBeLessThan(mobileStack.ctaTop);
    expect(mobileStack.ctaHeight).toBeGreaterThanOrEqual(48);
    expect(mobileStack.ctaWidthDelta).toBeLessThanOrEqual(2);

    // Verify 200% root font-size zoom reflows without horizontal overflow
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const zoomOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(zoomOverflow).toBeLessThanOrEqual(0);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });

    // Verify dark mode seamless #1D2330 band + scanner-safe light quiet-zone QR + Axe scan (with modal open too!)
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
      document.documentElement.classList.add('dark');
    });
    await expect(page.locator('.air-page')).toHaveCSS('background-color', 'rgb(19, 22, 31)');
    const darkStyles = await page.evaluate(() => {
      const appBand = document.getElementById('mobile-app')!;
      const qrPlate = document.querySelector('.air-mobile-app__qr-bg')!;
      const qrInk = document.querySelector('.air-mobile-app__qr-fg')!;
      return {
        bandBg: getComputedStyle(appBand).backgroundColor,
        qrPlateFill: getComputedStyle(qrPlate).fill,
        qrInkFill: getComputedStyle(qrInk).fill,
      };
    });
    expect(darkStyles.bandBg).toBe('rgb(29, 35, 48)'); // #1D2330
    expect(darkStyles.qrPlateFill).toBe('rgb(248, 250, 252)'); // #F8FAFC light quiet-zone
    expect(darkStyles.qrInkFill).toBe('rgb(17, 24, 39)'); // #111827 dark modules

    const darkHomeAxe = await new AxeBuilder({ page }).analyze();
    expect(
      darkHomeAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    await page.locator('.air-hero-app button.air-app-pill--secondary').click();
    await expect(page.locator('dialog.scs-app-qr-dialog')).toBeVisible();
    const darkDialogAxe = await new AxeBuilder({ page })
      .include('dialog.scs-app-qr-dialog')
      .analyze();
    expect(darkDialogAxe.violations).toEqual([]);
  });

  test('captures live homepage v02 screenshots when SCS_HOME_APP_V02_SHOTS_DIR is set', async ({
    page,
  }) => {
    const shotsDir = process.env.SCS_HOME_APP_V02_SHOTS_DIR?.trim();
    test.skip(!shotsDir, 'SCS_HOME_APP_V02_SHOTS_DIR is not set');
    if (!shotsDir) return;

    await mkdir(shotsDir, { recursive: true });
    await page.addInitScript(() => {
      window.sessionStorage.setItem('scswiki.channel.seen.v2', '1');
      window.localStorage.removeItem('scs:session-hint');
      window.localStorage.setItem('scs:mock-role', 'anonymous');
    });

    // 1. 1440x1200 Light Mode
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.goto('/');
    await expect(page.locator('#mobile-app')).toBeVisible();
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
      document.documentElement.classList.remove('dark');
    });
    await page.waitForTimeout(350);
    await page.screenshot({
      path: path.join(shotsDir, 'home-desktop-1440x1200-light.png'),
      fullPage: true,
    });

    // 2. 1440x1200 QR Install Dialog Open (Light)
    await page.locator('.air-hero-app button.air-app-pill--secondary').click();
    await expect(page.locator('dialog.scs-app-qr-dialog')).toBeVisible();
    await page.screenshot({
      path: path.join(shotsDir, 'home-desktop-1440x1200-qr-dialog.png'),
    });
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog.scs-app-qr-dialog')).toBeHidden();

    // 3. 1440x1200 Dark Mode
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.localStorage.setItem('vitepress-theme-appearance', 'dark');
      document.documentElement.classList.add('dark');
    });
    await page.waitForTimeout(250);
    await page.screenshot({
      path: path.join(shotsDir, 'home-desktop-1440x1200-dark.png'),
      fullPage: true,
    });

    // 4. 375x812 Mobile (Light)
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => {
      window.localStorage.setItem('vitepress-theme-appearance', 'light');
      document.documentElement.classList.remove('dark');
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(250);
    await page.screenshot({
      path: path.join(shotsDir, 'home-mobile-375x812-light.png'),
      fullPage: true,
    });
  });
});
