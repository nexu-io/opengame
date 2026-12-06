/**
 * Generates clean, user- and agent-friendly Markdown pages, /llms.txt, /llms-full.txt,
 * and /sitemap.md from data/capabilities.json.
 */

export function escMdCell(str) {
  return String(str ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function buildMarkdownPages(data) {
  const pages = [];
  const { meta, statuses, cellStates, quickstart, modules, platforms, wishlist, changelog } = data;

  const statusText = (id) => statuses[id]?.label ?? id;
  const cellText = (cell) => {
    const def = cellStates[cell.state] ?? { symbol: '?', label: cell.state };
    return `${def.symbol} ${def.label}`;
  };

  // 1. Overview / Platform Capability Matrix
  const matrixHeader = `| 平台 | 状态 | 区域 | 形态 | ${modules.map((m) => escMdCell(m.shortZh)).join(' | ')} |`;
  const matrixSep = `| :--- | :--- | :--- | :--- | ${modules.map(() => ':---').join(' | ')} |`;
  const matrixRows = platforms.map((p) => {
    const cells = modules.map((m) => escMdCell(cellText(p.capabilities[m.id]))).join(' | ');
    return `| ${escMdCell(p.name)} | ${escMdCell(statusText(p.status))} | ${escMdCell(p.regionLabel)} | ${escMdCell(p.envLabel)} | ${cells} |`;
  });

  const overviewMd = [
    `# ${meta.title} — 平台能力矩阵`,
    '',
    `> 全局对象：\`window.${meta.globalName}\`｜通用桥接 sdkVersion：${meta.version}（Playgama 导出未设置 sdkVersion）｜更新：${meta.updatedAt}`,
    '',
    '汇总各游戏平台当前的 SDK 支持情况（已支持、部分支持、适配中、计划支持与不支持）。',
    '',
    '## 能力矩阵',
    '',
    matrixHeader,
    matrixSep,
    ...matrixRows,
    '',
    '## 状态说明',
    '',
    ...Object.entries(cellStates).map(([, def]) => `- **${def.symbol} ${def.label}**`),
    '',
  ].join('\n');

  pages.push({
    slug: 'overview',
    route: '/',
    title: '平台能力矩阵',
    section: '开始',
    description: '各游戏平台与 SDK 能力的支持汇总矩阵。',
    markdown: overviewMd,
  });

  // 2. Agent-Native Quickstart
  const quickstartMd = [
    `# ${meta.title} — 快速开始`,
    '',
    '在 OpenGame 制作游戏时，直接用自然语言向 Super Agent 描述需求即可自动接入统一 SDK，无需手写配置文件。',
    '',
    '## 直接对 Super Agent 说',
    '',
    ...quickstart.prompts.flatMap((item) => [
      `### ${item.title}（${item.tag}）`,
      '',
      `> ${item.prompt}`,
      '',
    ]),
    '## 三步完成发布',
    '',
    ...quickstart.steps.map((s, idx) => `${idx + 1}. **${s.title}**：${s.desc}`),
    '',
    '## 接入约定与导出边界',
    '',
    ...quickstart.guarantees.map((g) => `- **${g.title}**：${g.desc}`),
    '',
    '## API 模块',
    '',
    ...modules.map((m) => `- **${m.zh}（\`${m.id}\`）**：${m.summary} → \`/pages/api-${m.id}.md\``),
    '',
  ].join('\n');

  pages.push({
    slug: 'quickstart',
    route: '/quickstart',
    title: '快速开始',
    section: '开始',
    description: '在 OpenGame 中用对话向 Super Agent 接入 SDK 的示例与三步流程。',
    markdown: quickstartMd,
  });

  // 3. API Overview
  const apiOverviewMd = [
    `# ${meta.title} — API 参考`,
    '',
    `全局对象：\`window.${meta.globalName}\`（兼容别名：${meta.legacyAliases.map((a) => `\`${a}\``).join(', ')}）。SUD/通用桥接暴露 \`sdkVersion: "${meta.version}"\`；Playgama 导出桥接未设置 \`sdkVersion\`（暴露 \`provider: "playgama"\`）。`,
    '',
    '| 模块 | 标识 | 接口数 | 说明 | 文档 |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...modules.map(
      (m) =>
        `| ${escMdCell(m.zh)} | \`${escMdCell(m.id)}\` | ${m.methods.length} | ${escMdCell(m.summary)} | \`/pages/api-${escMdCell(m.id)}.md\` |`,
    ),
    '',
  ].join('\n');

  pages.push({
    slug: 'api-overview',
    route: '/api',
    title: 'API 概览',
    section: 'API 参考',
    description: '7 大 SDK 能力模块总览。',
    markdown: apiOverviewMd,
  });

  // 4. Per-module API Detail Pages
  for (const m of modules) {
    const mMd = [
      `# ${m.zh}（${m.name}）`,
      '',
      `> 全局路径：\`window.${meta.globalName}.${m.id === 'engagement' ? 'engagement / ui' : m.id}\``,
      '',
      m.summary,
      '',
      ...(m.prompts?.length
        ? ['## 对 Agent 这样说', '', ...m.prompts.map((p) => `> ${p}\n`)]
        : []),
      '## 接口列表',
      '',
      '| 方法 | 返回值 | 说明 |',
      '| :--- | :--- | :--- |',
      ...m.methods.map(
        (fn) =>
          `| \`${escMdCell(fn.sig)}\` | \`${escMdCell(fn.returns || 'void')}\` | ${escMdCell(fn.desc)} |`,
      ),
      '',
      ...(m.returnShape ? [`返回值结构：\`${m.returnShape}\``, ''] : []),
      '## 调用示例',
      '',
      '```js',
      m.example,
      '```',
      '',
      ...(m.tips?.length
        ? ['## 使用建议', '', ...m.tips.map((t) => `- ${t}`), '']
        : []),
      '## 各平台支持情况',
      '',
      '| 平台 | 状态 | 说明 |',
      '| :--- | :--- | :--- |',
      ...platforms.map((p) => {
        const c = p.capabilities[m.id];
        return `| ${escMdCell(p.name)} | ${escMdCell(cellText(c))} | ${escMdCell(c.note)} |`;
      }),
      '',
    ].join('\n');

    pages.push({
      slug: `api-${m.id}`,
      route: `/api/${m.id}`,
      title: `${m.zh} (${m.id})`,
      section: 'API 参考',
      description: m.summary,
      markdown: mMd,
    });
  }

  // 5. Per-platform detail pages (deep-linked from matrix drawer & Agent index)
  for (const p of platforms) {
    const capLines = modules.map((m) => {
      const c = p.capabilities[m.id];
      return `| ${escMdCell(m.zh)}（\`${escMdCell(m.id)}\`） | ${escMdCell(cellText(c))} | ${escMdCell(c.note)} |`;
    });

    const pMd = [
      `# ${p.name}`,
      '',
      `> 状态：${statusText(p.status)}｜区域：${p.regionLabel}｜形态：${p.envLabel}｜更新：${p.lastVerified}`,
      '',
      p.tagline,
      '',
      '## 基本信息',
      '',
      `- **免逐个注册**：${p.kycProxyLabel}`,
      `- **接入方式**：${p.autoInject ? '导出自动接入' : '手动配置 / 计划自动接入'}`,
      `- **需要广告位 ID**：${p.needsAdUnitId ? '是' : '否'}`,
      `- **发布方式**：${p.automation}`,
      `- **包体格式**：${p.packageFormat}`,
      `- **包体上限**：${p.sizeLimit}`,
      `- **分成与结算**：${p.revShare}`,
      `- **资质要求**：${p.qualification}`,
      '',
      '## 能力支持',
      '',
      '| 能力 | 状态 | 说明 |',
      '| :--- | :--- | :--- |',
      ...capLines,
      '',
      '## 发布步骤',
      '',
      ...p.steps.map((s, idx) => `${idx + 1}. ${s}`),
      '',
      '## 注意事项',
      '',
      ...p.pitfalls.map((s) => `- ${s}`),
      '',
      ...(p.links.length
        ? ['## 官方链接', '', ...p.links.map((l) => `- [${l.label}](${l.url})`), '']
        : []),
    ].join('\n');

    pages.push({
      slug: `platform-${p.id}`,
      route: `/platforms/${p.id}`,
      title: p.shortName,
      section: '平台详情',
      description: p.tagline,
      markdown: pMd,
    });
  }

  // 6. Wishlist
  const wishlistMd = [
    '# 许愿池',
    '',
    `提交新需求：${wishlist.githubIssuesUrl}/new`,
    '',
    '| 类别 | 需求 | 区域 | 状态 | 说明 |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...wishlist.items.map(
      (w) =>
        `| ${w.category === 'platform' ? '新平台' : 'SDK 能力'} | ${escMdCell(w.title)} | ${escMdCell(w.region)} | ${escMdCell(statusText(w.status))} | ${escMdCell(w.summary)} |`,
    ),
    '',
  ].join('\n');

  pages.push({
    slug: 'wishlist',
    route: '/wishlist',
    title: '许愿池',
    section: '反馈与记录',
    description: '候选新平台与 SDK 能力列表，支持投票与提交新需求。',
    markdown: wishlistMd,
  });

  // 7. Changelog
  const changelogMd = [
    '# 更新日志',
    '',
    ...changelog.map((c) => `- **${c.date} · ${c.tag}**：**${c.title}** — ${c.summary}`),
    '',
  ].join('\n');

  pages.push({
    slug: 'changelog',
    route: '/changelog',
    title: '更新日志',
    section: '反馈与记录',
    description: 'SDK 与平台支持的重要更新记录。',
    markdown: changelogMd,
  });

  // 8. Agent Index
  const agentMd = [
    '# AI 文档索引',
    '',
    '所有页面均提供纯文本 Markdown 与结构化 JSON，方便 AI 助手直接读取：',
    '',
    '- `/llms.txt` — 站点导航索引',
    '- `/llms-full.txt` — 完整纯文本合集',
    '- `/sitemap.md` — Markdown 站点地图',
    '- `/capabilities.json` — 结构化能力矩阵数据',
    '- `/pages/<slug>.md` — 单页纯文本 Markdown',
    '',
  ].join('\n');

  pages.push({
    slug: 'agent-index',
    route: '/agent-index',
    title: 'AI 文档索引',
    section: 'AI 文档',
    description: 'llms.txt、llms-full.txt、capabilities.json 与单页 .md 地址。',
    markdown: agentMd,
  });

  return pages;
}

export function buildLlmsTxt(data, pages, baseUrl = '') {
  const prefix = baseUrl.replace(/\/$/, '');
  const grouped = new Map();
  for (const p of pages) {
    if (!grouped.has(p.section)) grouped.set(p.section, []);
    grouped.get(p.section).push(p);
  }
  const lines = [
    `# ${data.meta.title}`,
    '',
    `> ${data.meta.subtitle}`,
    `> JSON: ${prefix}/capabilities.json | Full text: ${prefix}/llms-full.txt | Updated: ${data.meta.updatedAt}`,
    '',
  ];
  for (const [section, list] of grouped) {
    lines.push(`## ${section}`, '');
    for (const p of list) {
      lines.push(`- [${p.title}](${prefix}/pages/${p.slug}.md): ${p.description}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function buildLlmsFullTxt(data, pages) {
  const header = [
    `# ${data.meta.title}`,
    '',
    `Updated ${data.meta.updatedAt}.`,
    '',
  ].join('\n');
  return header + pages.map((p) => `\n---\n\n${p.markdown}`).join('\n');
}
