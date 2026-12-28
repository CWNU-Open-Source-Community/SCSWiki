import { readFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type DefaultTheme, type HeadConfig } from 'vitepress';
import katex from 'markdown-it-katex';
import { emitMobileBundle, mobileBundleDevPlugin } from './mobile-bundle';
import { nav } from './nav';
import { MOBILE_APP_NAV_HREF, MOBILE_APP_NAV_TEXT } from './theme/home/mobile-app';
import { getStaticPageContributors } from './page-contributors';
import { emitPageSources, pageSourcesDevPlugin } from './page-sources';
import { isPrivatePageUrl } from './private-pages';
import { sidebar } from './sidebar';
import { emitSkill, skillAssetDevPlugin } from './skill-asset';
import { readTimetables } from './theme/home/guide-data';

const base = process.env.VITEPRESS_BASE ?? '/';
const siteOrigin = 'https://scswiki.com';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const pdfAssets = path.join(repoRoot, 'node_modules/pdfjs-dist');

const facultyNavIndex = nav.findIndex((item) => item.text === '学院师资');
const mobileAppNavItem: DefaultTheme.NavItem = {
  text: MOBILE_APP_NAV_TEXT,
  link: MOBILE_APP_NAV_HREF,
};
const themeNav: DefaultTheme.NavItem[] =
  facultyNavIndex >= 0
    ? [...nav.slice(0, facultyNavIndex + 1), mobileAppNavItem, ...nav.slice(facultyNavIndex + 1)]
    : [...nav, mobileAppNavItem];

function canonicalPathFromRelative(relativePath: string) {
  const clean = relativePath.replace(/(?:^|\/)index\.md$/, '/').replace(/\.md$/, '');
  if (!clean || clean === '/') {
    return '/';
  }
  return clean.startsWith('/') ? clean : `/${clean}`;
}

export default defineConfig({
  title: 'SCSWiki',
  description: '西华师范大学计算机学院学生知识库（非官方）',
  lang: 'zh-CN',
  base,
  sitemap: {
    hostname: siteOrigin,
    transformItems: (items) =>
      items.filter(
        (item) =>
          !isPrivatePageUrl(item.url) &&
          !/^\/?mobile-bundle(?:\/|$)/i.test(item.url.replace(/^https?:\/\/[^/]+/i, '')),
      ),
  },
  vite: {
    envDir: repoRoot,
    plugins: [
      pageSourcesDevPlugin(path.join(repoRoot, 'docs')),
      skillAssetDevPlugin(repoRoot),
      mobileBundleDevPlugin(path.join(repoRoot, 'docs')),
    ],
    define: {
      __PDF_DEV_ROOT__: JSON.stringify('/@fs/' + pdfAssets.replaceAll('\\', '/') + '/'),
    },
    // Loaded only by lazy chunks. Found late on a cold cache, they make Vite reload the page mid-click.
    optimizeDeps: { include: ['markdown-it', 'zod'] },
    server: {
      proxy: {
        '/__scs': {
          target: process.env.SCS_DEV_API_TARGET ?? 'http://127.0.0.1:8787',
          changeOrigin: true,
          rewrite: (reqPath) => reqPath.replace(/^\/__scs/, ''),
          configure(proxy) {
            proxy.on('proxyReq', (request) => {
              const cookie = request.getHeader('cookie');
              if (typeof cookie === 'string') {
                request.setHeader(
                  'cookie',
                  cookie.replace(/\bscs_dev_(session|preauth|ticket)=/g, '__Host-scs_$1='),
                );
              }
            });
            proxy.on('proxyRes', (response) => {
              const cookies = response.headers['set-cookie'];
              if (!cookies) return;
              response.headers['set-cookie'] = cookies.map((item) =>
                item
                  .replace(/^__Host-scs_(session|preauth|ticket)=/, 'scs_dev_$1=')
                  .replace(/;\s*Secure/gi, ''),
              );
            });
          },
        },
      },
    },
  },
  // Keep PDF.js character maps and fonts on the same origin as the course files.
  async buildEnd({ outDir }) {
    for (const name of ['cmaps', 'standard_fonts', 'LICENSE']) {
      await cp(path.join(pdfAssets, name), path.join(outDir, 'pdfjs', name), { recursive: true });
    }
    await emitPageSources(path.join(repoRoot, 'docs'), outDir);
    await emitSkill(repoRoot, outDir);
    await emitMobileBundle(path.join(repoRoot, 'docs'), outDir);
  },
  transformPageData(page) {
    if (page.params?.sectionId) {
      page.title = page.params.title;
    }
    if (page.params?.sectionId === 'campus') {
      page.frontmatter.timetables = readTimetables(
        readFileSync(path.join(repoRoot, 'docs/start/sh.md'), 'utf8'),
      );
    }
    if (!page.frontmatter.meta_exempt) {
      page.frontmatter.scsContributors = getStaticPageContributors(page.relativePath, repoRoot);
    }
    // Give the file list and the document room to sit side by side on a desktop.
    if (page.relativePath.startsWith('materials/')) {
      Object.assign(page.frontmatter, {
        sidebar: false,
        aside: false,
        pageClass: 'scs-material-doc',
      });
    }
  },
  cleanUrls: true,
  scrollOffset: 88,
  head: [['link', { href: '/logo.svg', rel: 'icon', type: 'image/svg+xml' }]],
  transformHead({ pageData, siteData }) {
    const canonicalPath = canonicalPathFromRelative(pageData.relativePath);
    const canonicalUrl = `${siteOrigin}${canonicalPath}`;
    const pageTitle = pageData.title ? `${pageData.title} | ${siteData.title}` : siteData.title;
    const pageDescription =
      pageData.description ||
      (typeof pageData.frontmatter?.description === 'string'
        ? pageData.frontmatter.description
        : '') ||
      siteData.description;
    const ogImage = `${siteOrigin}/logo.svg`;

    const head: HeadConfig[] = [
      ['link', { rel: 'canonical', href: canonicalUrl }],
      ['meta', { property: 'og:type', content: canonicalPath === '/' ? 'website' : 'article' }],
      ['meta', { property: 'og:site_name', content: siteData.title }],
      ['meta', { property: 'og:locale', content: 'zh_CN' }],
      ['meta', { property: 'og:title', content: pageTitle }],
      ['meta', { property: 'og:description', content: pageDescription }],
      ['meta', { property: 'og:url', content: canonicalUrl }],
      ['meta', { property: 'og:image', content: ogImage }],
      ['meta', { name: 'twitter:card', content: 'summary' }],
      ['meta', { name: 'twitter:title', content: pageTitle }],
      ['meta', { name: 'twitter:description', content: pageDescription }],
    ];
    if (pageData.frontmatter?.scsPrivate) {
      head.push(['meta', { name: 'robots', content: 'noindex' }]);
    }
    return head;
  },
  lastUpdated: true,
  ignoreDeadLinks: false,
  markdown: {
    image: {
      lazyLoading: true,
    },
    config(md) {
      md.use(katex, {
        throwOnError: false,
      });

      // 为 Markdown 表格包一层可横向滚动的容器，避免窄屏下单元格被挤成逐字换行。
      const renderToken: NonNullable<typeof md.renderer.rules.table_open> = (
        tokens,
        idx,
        options,
        _env,
        self,
      ) => self.renderToken(tokens, idx, options);
      const tableOpen = md.renderer.rules.table_open ?? renderToken;
      const tableClose = md.renderer.rules.table_close ?? renderToken;
      md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
        `<div class="scs-table-wrap">${tableOpen(tokens, idx, options, env, self)}`;
      md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
        `${tableClose(tokens, idx, options, env, self)}</div>`;
    },
  },
  themeConfig: {
    logo: '/logo.svg',
    sidebarMenuLabel: '栏目',
    returnToTopLabel: '返回顶部',
    darkModeSwitchLabel: '外观',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
    nav: themeNav,
    sidebar,
    outline: {
      level: [2, 3],
      label: '目录',
    },
    search: {
      provider: 'local',
      options: {
        locales: {
          root: {
            translations: {
              button: {
                buttonText: '搜索文档',
                buttonAriaLabel: '搜索文档',
              },
              modal: {
                displayDetails: '显示详情',
                resetButtonTitle: '清除搜索',
                backButtonTitle: '关闭搜索',
                noResultsText: '没有找到结果',
                footer: {
                  selectText: '选择',
                  selectKeyAriaLabel: '回车',
                  navigateText: '切换',
                  navigateUpKeyAriaLabel: '上箭头',
                  navigateDownKeyAriaLabel: '下箭头',
                  closeText: '关闭',
                  closeKeyAriaLabel: 'Esc',
                },
              },
            },
          },
        },
      },
    },
    docFooter: {
      prev: '上一篇',
      next: '下一篇',
    },
    lastUpdated: {
      text: '页面最后更新',
      formatOptions: {
        dateStyle: 'medium',
        timeStyle: 'short',
      },
    },
    editLink: {
      pattern: 'https://github.com/CWNU-Open-Source-Community/SCSWiki/edit/main/docs/:path',
      text: '在 GitHub 上编辑此页',
    },
    footer: {
      copyright: 'Code: MIT. Content: CC BY-SA 4.0.',
    },
  },
});
