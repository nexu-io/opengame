/**
 * Frontend-to-Backend handoff adapter for OpenDesign Old Desktop -> Cloud Migration UI shell.
 *
 * TODO(backend): Replace `defaultMockMigrationAdapter` with real desktop-bridge / cloud API calls:
 * - checkAccountMatch: compare desktop client session identity vs current cloud web session
 * - scanLocalProjects: read desktop manifest (HTML/Deck editable, other archived, external dirs, excluded secrets)
 * - startMigrationUpload: chunked idempotent upload keyed by (sourceProjectId, sourceHash, workspaceId)
 * - revokeUploadAuth: revoke active desktop upload token without deleting already-verified cloud copies
 * - deleteCloudCopies: delete selected cloud copies only (never touches local disk)
 * - setLocalSoftHide: toggle local desktop soft-hide marker (never physically deletes local files)
 */

export type MigrationBucket = 'editable' | 'archived' | 'external_dir';

export interface ExternalDirFileItem {
  name: string;
  sizeMb: number;
  included: boolean;
}

export interface LocalMigrationItem {
  id: string;
  title: string;
  formatLabel: string;
  sizeMb: number;
  bucket: MigrationBucket;
  defaultSelected: boolean;
  /** Only populated for `external_dir` items, which are opt-in and list their files inline. */
  externalPath?: string;
  externalFiles?: ExternalDirFileItem[];
  skippedSensitiveFiles?: string[];
}

export const PROJECT_SIZE_LIMIT_MB = 200;

export function isOversized(item: LocalMigrationItem) {
  return item.bucket !== 'external_dir' && item.sizeMb > PROJECT_SIZE_LIMIT_MB;
}

export interface MigrationWorkspaceOption {
  id: string;
  name: string;
  kind: 'personal' | 'team' | 'enterprise_locked';
  description: string;
  lockedReason?: string;
}

export interface AccountMatchResult {
  desktopEmail: string;
  cloudEmail: string;
  matched: boolean;
  localProjectCount: number;
}

export interface LocalScanResult {
  items: LocalMigrationItem[];
  workspaces: MigrationWorkspaceOption[];
  excludedSecretsCount: number;
  excludedSecretExamples: string[];
}

export interface MigratedCloudItem {
  sourceId: string;
  id: string;
  title: string;
  formatLabel: string;
  editable: boolean;
  workspaceName: string;
  sourceLabel: string;
  migratedAt: string;
  /** Optional sample for Fork collaboration preview */
  sharedByTeam?: boolean;
}

export interface CloudMigrationAdapter {
  checkAccountMatch(): Promise<AccountMatchResult>;
  scanLocalProjects(): Promise<LocalScanResult>;
  startMigrationUpload(params: {
    targetAccount: string;
    workspaceId: string;
    selectedIds: string[];
    simulateNetworkDrop?: boolean;
    onProgress?: (percent: number, message: string) => void;
  }): Promise<{ ok: boolean; uploadedIds: string[]; failedIds: string[] }>;
  revokeUploadAuth(): Promise<void>;
  deleteCloudCopies(ids: string[]): Promise<void>;
  setLocalSoftHide(hidden: boolean): Promise<void>;
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function sampleFolder(path: string, files: [string, number][]): LocalMigrationItem {
  const title = path.split('/').at(-1)!;
  return {
    id: `mig-ext-${title}`,
    title,
    formatLabel: '外部文件夹',
    sizeMb: Number(files.reduce((sum, [, size]) => sum + size, 0).toFixed(2)),
    bucket: 'external_dir',
    defaultSelected: false,
    externalPath: path,
    externalFiles: files.map(([name, sizeMb]) => ({ name, sizeMb, included: true })),
  };
}

export const defaultMockMigrationAdapter: CloudMigrationAdapter = {
  async checkAccountMatch() {
    return {
      desktopEmail: 'personal@gmail.com',
      cloudEmail: 'qiqi@company.com',
      matched: false,
      localProjectCount: 6,
    };
  },

  async scanLocalProjects() {
    return {
      items: [
        {
          id: 'mig-html-landing',
          title: '官网首发落地页原型',
          formatLabel: '原型',
          sizeMb: 12,
          bucket: 'editable',
          defaultSelected: true,
        },
        {
          id: 'mig-deck-q4',
          title: 'Q4 产品规划汇报',
          formatLabel: '幻灯片',
          sizeMb: 18,
          bucket: 'editable',
          defaultSelected: true,
        },
        {
          id: 'mig-html-onboarding',
          title: '新手引导落地页',
          formatLabel: '原型',
          sizeMb: 9,
          bucket: 'editable',
          defaultSelected: true,
        },
        {
          id: 'mig-launch-video',
          title: '产品发布会视频',
          formatLabel: '视频',
          sizeMb: 258,
          bucket: 'editable',
          defaultSelected: false,
        },
        {
          id: 'mig-react-pricing',
          title: '订阅定价交互组件',
          formatLabel: 'React 组件',
          sizeMb: 24,
          bucket: 'archived',
          defaultSelected: true,
        },
        {
          id: 'mig-svg-brand',
          title: '品牌规范与 SVG 图表资产包',
          formatLabel: '设计资产包',
          sizeMb: 16,
          bucket: 'archived',
          defaultSelected: true,
        },
        {
          ...sampleFolder('~/Desktop/client-assets', [
            ['hero-banner.png', 4.2], ['logo-light.svg', 0.3], ['landing-copy.md', 0.1], ['product-shots.zip', 9.4],
          ]),
          skippedSensitiveFiles: ['.env.local', '.DS_Store'],
        },
        sampleFolder('~/Documents/品牌视觉', [
          ['品牌手册.pdf', 28.5], ['品牌标志.svg', 0.5], ['辅助图形.ai', 7],
        ]),
        sampleFolder('~/Pictures/产品摄影', [
          ['产品主图.jpg', 8.6], ['细节特写.jpg', 6.4], ['使用场景.jpg', 7],
        ]),
        sampleFolder('~/Desktop/活动海报', [['横版海报.png', 5.5], ['竖版海报.png', 3.5]]),
        sampleFolder('~/Documents/Design/app-icons', [['icons.svg', 0.8], ['icons@2x.zip', 3.2]]),
        sampleFolder('~/Downloads/文案素材', [['首页文案.md', 0.2], ['产品介绍.pdf', 1.3]]),
      ],
      workspaces: [
        {
          id: 'ws-personal',
          name: '个人空间',
          kind: 'personal',
          description: '仅你可见',
        },
        {
          id: 'ws-team-design',
          name: '设计团队空间',
          kind: 'team',
          description: '团队成员可查看，编辑和下载权限由角色决定',
        },
        {
          id: 'ws-enterprise-locked',
          name: '公司受管空间',
          kind: 'enterprise_locked',
          description: '需要管理员批准',
          lockedReason: '受管企业空间尚未开启云端迁移权限，请联系管理员批准。',
        },
      ],
      excludedSecretsCount: 4,
      excludedSecretExamples: ['.env', 'API Key', '登录 Token / Cookie', '本机 Coding Agent 配置与本地记忆'],
    };
  },

  async startMigrationUpload({ selectedIds, simulateNetworkDrop, onProgress }) {
    onProgress?.(0, '正在准备导入…');
    await delay(350);
    for (const [index, id] of selectedIds.entries()) {
      onProgress?.(Math.round(index / selectedIds.length * 100), '正在导入第 ' + (index + 1) + ' 项，共 ' + selectedIds.length + ' 项');
      await delay(450);
      if (simulateNetworkDrop && index === selectedIds.length - 1) {
        return { ok: false, uploadedIds: selectedIds.slice(0, index), failedIds: [id] };
      }
    }
    onProgress?.(100, '导入完成');
    return { ok: true, uploadedIds: selectedIds, failedIds: [] };
  },

  async revokeUploadAuth() {
    await delay(120);
  },

  async deleteCloudCopies() {
    await delay(150);
  },

  async setLocalSoftHide() {
    await delay(100);
  },
};

// Local preview links exercise alternate UI states without changing the signed-in user.
export const migrationDemo = import.meta.env.DEV && typeof window !== 'undefined'
  ? new URLSearchParams(window.location.search).get('migrationDemo')
  : null;

export function createMigrationDemo(scenario: string | null): CloudMigrationAdapter {
  const mock = defaultMockMigrationAdapter;
  let firstScan = true;
  let firstUpload = true;
  return {
    ...mock,
    async checkAccountMatch() {
      const account = await mock.checkAccountMatch();
      if (scenario === 'empty') account.localProjectCount = 0;
      if (scenario === 'same') return { ...account, matched: true, desktopEmail: account.cloudEmail };
      return account;
    },
    async scanLocalProjects() {
      if (scenario === 'error' && firstScan) {
        firstScan = false;
        throw new Error('Demo scan failed');
      }
      const scan = await mock.scanLocalProjects();
      if (scenario === 'empty') return { ...scan, items: [] };
      if (scenario === 'locked') scan.workspaces = scan.workspaces.filter(ws => ws.kind === 'enterprise_locked');
      return scan;
    },
    startMigrationUpload(params) {
      const simulateNetworkDrop = scenario === 'interrupted' && firstUpload;
      firstUpload = false;
      return mock.startMigrationUpload({ ...params, simulateNetworkDrop });
    },
  };
}

export interface MigrationBatch {
  id: string;
  account: string;
  workspace: MigrationWorkspaceOption;
  items: MigratedCloudItem[];
  partial: boolean;
}
