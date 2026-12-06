import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@rspress/core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ledger = JSON.parse(readFileSync(join(__dirname, 'data', 'capabilities.json'), 'utf8'));

export default defineConfig({
  root: join(__dirname, 'docs'),
  outDir: join(__dirname, 'dist'),
  lang: 'zh',
  title: 'Game SDK',
  description: 'OpenDesign Game SDK 平台能力矩阵、Agent 快速接入、API 参考与平台许愿池。',
  icon: '/design-system/brand/favicon.svg',
  logo: {
    light: '/design-system/opendesign-dark.svg',
    dark: '/design-system/opendesign-light.svg',
  },
  route: {
    cleanUrls: true,
  },
  // Clean Markdown twins, llms.txt & llms-full.txt are synced into docs/public by scripts/sync-content.mjs
  llms: false,
  markdown: {
    showLineNumbers: false,
  },
  search: {
    codeBlocks: true,
  },
  themeConfig: {
    darkMode: true,
    hideNavbar: 'never',
    enableScrollToTop: true,
    outlineTitle: '本页目录',
    prevPageText: '上一页',
    nextPageText: '下一页',
    searchPlaceholderText: '搜索平台、API 或接入说明…',
    searchNoResultsText: '未找到匹配内容',
    searchSuggestedQueryText: '试试搜索 ads、Playgama 或 存档',
    nav: [
      { text: '许愿池', link: '/wishlist', activeMatch: '^/wishlist' },
      { text: 'llms.txt', link: '/llms.txt' },
    ],
    sidebar: {
      '/': [
        {
          sectionHeaderText: '开始',
        },
        {
          text: '平台能力矩阵',
          link: '/',
        },
        {
          text: '快速开始',
          link: '/quickstart',
        },
        {
          sectionHeaderText: '开发参考',
        },
        {
          text: 'API 参考',
          collapsible: true,
          collapsed: false,
          items: ledger.modules.map((m: { id: string; zh: string }) => ({
            text: `${m.zh}`,
            tag: m.id,
            link: `/api/${m.id}`,
          })),
        },
        {
          sectionHeaderText: '反馈与记录',
        },
        {
          text: '许愿池',
          tag: String(ledger.wishlist.items.length),
          link: '/wishlist',
        },
        {
          text: '更新日志',
          link: '/changelog',
        },
      ],
    },
    footer: {
      message: 'OpenDesign Game SDK',
    },
  },
  builderConfig: {
    html: {
      tags: [
        { tag: 'link', attrs: { rel: 'alternate', type: 'text/plain', title: 'LLMs Index', href: '/llms.txt' } },
        { tag: 'link', attrs: { rel: 'alternate', type: 'application/json', title: 'Capabilities Matrix', href: '/capabilities.json' } },
        {
          tag: 'script',
          head: true,
          children:
            '(function(){var r=document.documentElement;r.setAttribute("data-motion-ui","");r.setAttribute("data-theme",r.classList.contains("rp-dark")?"dark":"light");})();',
        },
      ],
    },
    source: {
      alias: {
        '@data': join(__dirname, 'data'),
        '@components': join(__dirname, 'theme', 'components'),
      },
    },
    server: {
      headers: {
        'X-Content-Type-Options': 'nosniff',
      },
    },
  },
});
