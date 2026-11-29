import { rankSearchResults } from '../../../shared/fuzzy-search';

export type GameCloudSectionId =
  | 'overview'
  | 'database'
  | 'users'
  | 'storage'
  | 'ai'
  | 'agent-integrations'
  | 'functions'
  | 'security'
  | 'secrets'
  | 'runtime'
  | 'usage'
  | 'settings';

export type GameCloudSectionDescriptor = {
  id: GameCloudSectionId;
  group: 'core' | 'platform';
  parent?: 'ai';
  label: string;
  subtitle: string;
  icon: string;
  aliases: readonly string[];
};

export const GAME_CLOUD_SECTIONS: readonly GameCloudSectionDescriptor[] = [
  {
    id: 'overview',
    group: 'core',
    label: 'Overview',
    subtitle: 'Health, bindings, and quick AI-native Cloud setup for this project.',
    icon: 'bar-chart-box-line',
    aliases: ['Overview', 'Analytics', 'Cloud', 'More', 'Dashboard', '概览', '云服务', '更多', '分析', '总览'],
  },
  {
    id: 'database',
    group: 'core',
    label: 'Database',
    subtitle: 'View and manage the tables and data stored in your project.',
    icon: 'stack-line',
    aliases: ['Database', 'DB', 'SQL', 'Tables', 'Schema', 'Postgres', 'Saves', 'Leaderboard', '数据库', '数据表', '表结构', 'SQL编辑器'],
  },
  {
    id: 'users',
    group: 'core',
    label: 'Users',
    subtitle: 'Manage player authentication providers and registered or guest accounts.',
    icon: 'group-line',
    aliases: ['Users', 'Auth', 'Players', 'Login', 'Sign in', 'Accounts', 'Guest', '用户', '玩家', '登录', '认证', '账号'],
  },
  {
    id: 'storage',
    group: 'core',
    label: 'Storage',
    subtitle: 'View and manage buckets and uploaded files stored in your project.',
    icon: 'folder-3-line',
    aliases: ['Storage', 'Bucket', 'Buckets', 'Files', 'Upload', 'Assets', 'Object Storage', '存储', '对象存储', '存储桶', '文件上传'],
  },
  {
    id: 'ai',
    group: 'core',
    label: 'AI',
    subtitle: "Monitor your project's AI activity, credits, latency, and models.",
    icon: 'sparkling-line',
    aliases: ['AI', 'LLM', 'Models', 'Credits', 'Gateway', 'Inference', 'AI模型', '大模型', '额度', '推理'],
  },
  {
    id: 'agent-integrations',
    group: 'core',
    parent: 'ai',
    label: 'Agent integrations',
    subtitle: 'Project-bound CLI commands, MCP endpoints, and scoped API keys.',
    icon: 'plug-line',
    aliases: ['CLI', 'MCP', 'Agent integrations', 'API Keys', 'Project Binding', 'Connectors', '命令行', '项目绑定', '外部调用', '商业化'],
  },
  {
    id: 'functions',
    group: 'core',
    label: 'Edge functions',
    subtitle: 'Server-side endpoints and anti-cheat verification bound to your project.',
    icon: 'flashlight-line',
    aliases: ['Edge functions', 'Serverless', 'Anti-cheat', 'Functions', 'API', '边缘函数', '云函数', '服务端', '防作弊'],
  },
  {
    id: 'security',
    group: 'core',
    label: 'Security',
    subtitle: 'Row-level security policies, secret leak scans, and compliance checks.',
    icon: 'shield-check-line',
    aliases: ['Security', 'RLS', 'Policies', 'Compliance', 'Audit', '安全', '权限策略', '合规检查'],
  },
  {
    id: 'secrets',
    group: 'platform',
    label: 'Secrets',
    subtitle: 'Encrypted server-side environment secrets stored outside your client bundle.',
    icon: 'lock-line',
    aliases: ['Secrets', 'Env', 'API Key', 'Token', 'Credentials', '密钥', '环境变量', '凭据'],
  },
  {
    id: 'runtime',
    group: 'platform',
    label: 'OS & Runtime',
    subtitle: 'Isolated backend workspace, local stack lifecycle, ports, and diagnostics.',
    icon: 'computer-line',
    aliases: ['OS', 'Runtime', 'Docker', 'Supabase', 'Ports', 'Sandbox', '系统', '运行时', '端口', '容器'],
  },
  {
    id: 'usage',
    group: 'platform',
    label: 'Usage',
    subtitle: 'Metered requests, storage capacity, Edge calls, MCP invocations, and AI credits.',
    icon: 'equalizer-line',
    aliases: ['Usage', 'Billing', 'Quota', 'Credits', 'Metering', '用量', '配额', '计费'],
  },
  {
    id: 'settings',
    group: 'platform',
    label: 'Settings',
    subtitle: 'Provider connections, Supabase BYOK, custom endpoints, and multiplayer transport.',
    icon: 'settings-3-line',
    aliases: ['Settings', 'Connection', 'BYOK', 'Provider', 'Multiplayer', '设置', '连接配置', '多人联机'],
  },
];

export const OPEN_CLOUD_SECTION_EVENT = 'openmotion:open-cloud-section';
export const PENDING_CLOUD_SECTION_KEY = 'openmotion:pending-cloud-section';

export function isGameCloudSectionId(value: unknown): value is GameCloudSectionId {
  return typeof value === 'string' && GAME_CLOUD_SECTIONS.some(item => item.id === value);
}

export function searchCloudSections(
  query: string,
  t: (key: string) => string,
): GameCloudSectionDescriptor[] {
  const q = query.trim();
  if (!q) {
    return GAME_CLOUD_SECTIONS.filter(item =>
      ['database', 'users', 'storage', 'ai', 'agent-integrations', 'secrets'].includes(item.id),
    );
  }
  const ranked = rankSearchResults(GAME_CLOUD_SECTIONS, q, section => ({
    id: section.id,
    title: t(section.label),
    subtitle: t(section.subtitle),
    aliases: [...section.aliases, section.label, 'Cloud', 'More', '云端', '更多'],
  }));
  return ranked.map(entry => entry.item);
}

export function dispatchOpenCloudSection(section: GameCloudSectionId, gameId?: string) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(PENDING_CLOUD_SECTION_KEY, section);
  } catch {
    // Ignore storage restriction.
  }
  window.dispatchEvent(
    new CustomEvent<{ section: GameCloudSectionId; gameId?: string }>(OPEN_CLOUD_SECTION_EVENT, {
      detail: { section, ...(gameId ? { gameId } : {}) },
    }),
  );
}

export function consumePendingCloudSection(): GameCloudSectionId | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_CLOUD_SECTION_KEY);
    if (isGameCloudSectionId(raw)) {
      window.sessionStorage.removeItem(PENDING_CLOUD_SECTION_KEY);
      return raw;
    }
  } catch {
    // Ignore storage restriction.
  }
  return null;
}
