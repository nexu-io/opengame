import { createHash } from 'node:crypto';
import type { PublishApproval } from './publish-approval.ts';

const layout = `
  main { inline-size: min(100%, 56ch); margin: auto; padding: var(--motion-space-24); overflow-wrap: anywhere; }
  h1 { margin-block-end: var(--motion-space-8); }
  dt { color: var(--motion-muted); }
  dd { margin: 0 0 var(--motion-space-8); }
  form { display: flex; flex-wrap: wrap; gap: var(--motion-space-8); }
  form label { flex-basis: 100%; }
`;
const layoutHash = createHash('sha256').update(layout).digest('base64');

export const publishApprovalPageHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': `default-src 'none'; style-src 'self' 'sha256-${layoutHash}'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  'X-Frame-Options': 'DENY',
};

export function isPublishApprovalSubmission(headers: {
  origin?: string | null;
  site?: string | null;
  mode?: string | null;
  destination?: string | null;
  activation?: string | null;
}, origin: string): boolean {
  return headers.origin === origin && headers.site === 'same-origin'
    && headers.mode === 'navigate' && headers.destination === 'document' && headers.activation === '?1';
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}

const parameterLabels: Record<string, string> = {
  filePath: 'Entry file',
  sourcePath: 'Source',
  workspaceId: 'OpenDesign workspace',
  mode: 'Publish mode',
  title: 'Public title',
  embedUrl: 'Embedded game',
  revision: 'Revision',
  projectTitle: 'Project title',
  publication: 'Current public URL',
};

const approvalZh: Record<string, string> = {
  'Approve publish request': '批准发布请求',
  'Approve unpublish request': '批准下线请求',
  'Approved': '已批准',
  'Declined': '已拒绝',
  'Approval unavailable': '审批链接不可用',
  'Sign in to approve': '请先登录以审批请求',
  'This action creates or updates a public link.': '此操作将创建或更新公开链接。',
  'This action takes the public link offline.': '此操作将停用公开链接。',
  'Return to your agent to retry the request.': '请返回 Agent，重新发起刚才的请求。',
  'Return to your agent to continue.': '请返回 Agent 继续操作。',
  'Ask your agent for a new approval link.': '请让 Agent 生成新的审批链接。',
  'Sign in to Studio with the account that requested approval, then reopen this link.': '请使用发起审批请求的账号登录 Studio，再重新打开此链接。',
  'Project type': '项目类型',
  'Project': '项目',
  'Entry file': '入口文件',
  'Source': '来源',
  'OpenDesign workspace': 'OpenDesign 工作区',
  'Publish mode': '发布模式',
  'Public title': '公开标题',
  'Embedded game': '嵌入的游戏',
  'Revision': '版本',
  'Project title': '项目标题',
  'Current public URL': '当前公开链接',
  'Studio operator credential': 'Studio 操作员凭据',
  'Approve publish': '批准发布',
  'Approve unpublish': '批准下线',
  'Decline': '拒绝',
  'game': '游戏',
  'design': '设计',
  'html': 'HTML',
};

export function publishApprovalPage(
  state: 'pending' | 'approved' | 'declined' | 'unavailable' | 'signed_out',
  record?: PublishApproval,
  operatorCredential = false,
  locale: 'en' | 'zh-CN' = 'en',
): string {
  const t = (message: string) => locale === 'zh-CN' && Object.hasOwn(approvalZh, message) ? approvalZh[message] : message;
  const action = record?.action === 'unpublish' ? 'Unpublish' : 'Publish';
  const heading = {
    pending: `Approve ${action.toLowerCase()} request`,
    approved: 'Approved',
    declined: 'Declined',
    unavailable: 'Approval unavailable',
    signed_out: 'Sign in to approve',
  }[state];
  const detail = {
    pending: action === 'Publish' ? 'This action creates or updates a public link.' : 'This action takes the public link offline.',
    approved: 'Return to your agent to retry the request.',
    declined: 'Return to your agent to continue.',
    unavailable: 'Ask your agent for a new approval link.',
    signed_out: 'Sign in to Studio with the account that requested approval, then reopen this link.',
  }[state];
  const summary = record && state === 'pending' ? `
    <dl>
      <dt>${t('Project type')}</dt><dd>${escape(t(record.kind))}</dd>
      <dt>${t('Project')}</dt><dd><bdi>${escape(record.project)}</bdi></dd>
      ${Object.entries(record.parameters).filter(([key, value]) => value && Object.hasOwn(parameterLabels, key)).map(([key, value]) =>
        `<dt>${t(parameterLabels[key])}</dt><dd><bdi>${escape(String(value))}</bdi></dd>`).join('')}
    </dl>
    <form method="post">
      ${operatorCredential ? `<label class="ui-field">${t('Studio operator credential')} <input class="ui-input" name="operatorCredential" type="password" autocomplete="off"></label>` : ''}
      <button class="ui-button ui-button--primary" name="decision" value="approve">${t(`Approve ${action.toLowerCase()}`)}</button>
      <button class="ui-button ui-button--ghost" name="decision" value="decline">${t('Decline')}</button>
    </form>` : '';
  return `<!doctype html>
<html lang="${locale}" data-motion-ui>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t(heading)} · Studio</title>
<link rel="stylesheet" href="/design-system/ui.css">
<style>${layout}</style>
<body>
  <main>
    <h1>${t(heading)}</h1>
    <p>${t(detail)}</p>
    ${summary}
  </main>
</body>
</html>`;
}
