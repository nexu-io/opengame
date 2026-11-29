import type { GameBackendSummary } from '../../../shared/game-contract';
import {
  isPlayableAdArtifact,
  type SuperAgentArtifact,
  type SuperAgentChat,
  type SuperAgentMessage,
} from '../../../shared/super-agent';

export type WorkflowDomain =
  | 'game'
  | 'playable-ad'
  | 'design'
  | 'motion'
  | 'media'
  | 'coding'
  | 'general';

export type GameArchitectureChoice = 'undecided' | 'frontend' | 'fullstack';

export type WorkflowPublishState = {
  platformId?: string;
  stepIndex?: number;
  view?: 'list' | 'step' | 'result';
  statusTone?: 'idle' | 'running' | 'done' | 'error';
  statusKey?: string;
  linkUrl?: string;
  publishedPlatforms?: string[];
  packageReady?: boolean;
};

export type WorkflowNodeId =
  // Dynamic turn-level intelligence (contextual replies & assistant offers)
  | 'turn_explicit_reply'
  | 'turn_publish_continue'
  | 'turn_publish_help'
  | 'turn_assistant_offer'
  // Stage 0-6: Complete vertical Game Creation, Monetization, Publish & Growth lifecycle
  | 'game_idea_brainstorm'
  | 'game_idea_twist'
  | 'game_params_controls_style'
  | 'game_params_monetization'
  | 'game_platform_target'
  | 'game_arch_pure_frontend'
  | 'game_playable_mvp'
  | 'game_fix_errors'
  | 'game_polish_gameplay'
  | 'game_art_audio'
  | 'game_cloud_enable'
  | 'game_auth_players'
  | 'game_cloud_saves'
  | 'game_leaderboard_anticheat'
  | 'game_storage_buckets'
  | 'game_ai_gateway'
  | 'game_multiplayer_rooms'
  | 'game_secrets_mcp_bind'
  | 'game_security_audit'
  | 'game_remote_deploy_cloud'
  | 'game_publish_ship'
  | 'game_export_package'
  | 'game_trailer'
  | 'game_pitch_deck'
  | 'game_showcase_page'
  // Playable Ad lifecycle (strictly offline, zero Cloud/network)
  | 'ad_playable_mvp'
  | 'ad_hook_tutorial'
  | 'ad_endcard_cta'
  | 'ad_publish_bundle'
  // Design Studio lifecycle
  | 'design_created'
  | 'design_visual_polish'
  | 'design_interactive_states'
  | 'design_brand_kit'
  | 'design_publish_share'
  // Motion / Video lifecycle
  | 'motion_project_created'
  | 'motion_pacing_copy'
  | 'motion_audio_voice'
  | 'motion_export_render'
  // Media asset lifecycle
  | 'media_generated'
  | 'media_variations'
  | 'media_animate_video'
  | 'media_use_in_project'
  // Coding & General lifecycle
  | 'coding_implemented'
  | 'coding_add_tests'
  | 'coding_review_refactor'
  | 'coding_docs_usage'
  | 'general_answered'
  | 'general_recover_error'
  | 'general_deep_dive'
  | 'general_build_prototype'
  | 'general_action_plan';

export type WorkflowContext = {
  domain: WorkflowDomain;
  locale: string;
  projectTitle: string;
  turnCount: number;
  lastUserText: string;
  recentUserTexts: string[];
  lastAssistantText: string;
  recentTurnText: string;
  allConversationText: string;
  recentToolNames: string[];
  hasErrorState: boolean;
  isCancelled: boolean;
  isPlayableAd: boolean;
  hasFileChanges: boolean;
  artifacts: SuperAgentArtifact[];
  gameBackend?: GameBackendSummary | null;
  publishState?: WorkflowPublishState | null;
  targetPlatformLabel: string;
  architecture: GameArchitectureChoice;
  hasPublished: boolean;
  hasTrailer: boolean;
  hasPitchDeck: boolean;
  hasShowcasePage: boolean;
};

export type NextStepSuggestion = {
  id: string;
  nodeId: WorkflowNodeId;
  label: string;
  query: string;
  icon: string;
  primary?: boolean;
  tone?: 'accent' | 'neutral' | 'warn';
  stageReason: string;
};

export type WorkflowNodeDefinition = {
  id: WorkflowNodeId;
  domain: WorkflowDomain;
  stage: number;
  label: string;
  icon: string;
  tone?: 'accent' | 'neutral' | 'warn';
  requires: readonly WorkflowNodeId[];
  softRequires?: readonly WorkflowNodeId[];
  next: readonly WorkflowNodeId[];
  repeatable?: boolean;
  cooldownPattern?: RegExp;
  detectCompleted: (ctx: WorkflowContext) => boolean;
  detectMentioned?: (ctx: WorkflowContext) => boolean;
  dynamicBoost?: (ctx: WorkflowContext) => number;
  buildQuery: (ctx: WorkflowContext) => string;
  reason: string;
};

const isZh = (locale: string) => locale.toLowerCase().startsWith('zh');
const nameSuffix = (ctx: WorkflowContext) => (ctx.projectTitle ? `「${ctx.projectTitle}」` : '当前项目');
const nameSuffixEn = (ctx: WorkflowContext) => (ctx.projectTitle ? ` "${ctx.projectTitle}"` : ' this project');

const IDEA_TWIST_MENTION_RE = /\b(?:twist|mechanic|evolution|combo|roguelite|power[- ]?up|boss|mode|theme|idea)\b|创意|玩法反转|机制|进化|肉鸽|连击|道具|主题|点子/i;
const PARAMS_STYLE_MENTION_RE = /\b(?:portrait|landscape|9:16|16:9|orientation|resolution|art\s*style|controls|swipe|tap|parameter|setting|speed|timer)\b|竖屏|横屏|画风|参数|屏幕|操作方式|单手|时长|帧率|配色/i;
const MONETIZATION_MENTION_RE = /\b(?:monetiz|rewarded\s*ad|revive|double\s*coin|shop|skin|iap|earn|revenue|daily\s*reward|check[- ]?in|vip|pass)\b|变现|赚钱|激励视频|复活|双倍金币|商城|皮肤|内购|每日签到|广告位|收益/i;
const PLATFORM_MENTION_RE = /\b(?:wechat|douyin|tiktok|web\s*h5|mobile\s*web|mini\s*game|platform|app\s*store|itch)\b|微信小游戏|抖音小游戏|平台|小程序|网页端|移动端|上架/i;
const FRONTEND_ARCH_RE = /\b(?:pure\s*frontend|offline\s*only|no\s*server|client[- ]?only|local\s*storage|static\s*game)\b|纯前端|纯单机|不接后端|无服务器|本地存档|轻量单机/i;
const CLOUD_MENTION_RE = /\b(?:cloud|supabase|database|postgres|sql|table|rls|edge\s*function|backend|api\s*key|full[- ]?stack|online\s*data)\b|云服务|云端|数据库|后端|全栈|数据表|在线数据/i;
const AUTH_MENTION_RE = /\b(?:auth|login|sign\s*in|sign\s*up|account|player\s*profile|oauth|guest)\b|登录|注册|认证|账号|游客/i;
const SAVES_MENTION_RE = /\b(?:cloud\s*save|save\s*slot|persist|inventory|progress)\b|云存档|存档|保存进度|持久化/i;
const LEADERBOARD_MENTION_RE = /\b(?:leaderboard|ranking|high\s*score|anti[- ]?cheat|submit-score-verify)\b|排行榜|积分榜|全服排名|防作弊/i;
const STORAGE_MENTION_RE = /\b(?:storage|bucket|upload|avatar|asset\s*store|object\s*storage|file\s*upload)\b|存储桶|对象存储|上传文件|头像上传|文件存储/i;
const AI_MENTION_RE = /\b(?:ai\s*gateway|ai\s*npc|llm|gemini|openai|credit|dialog|procedural|ai\s*assistant)\b|AI\s*对话|大模型|智能提示|AI\s*助手|AI\s*角色/i;
const MULTIPLAYER_MENTION_RE = /\b(?:multiplayer|co-op|pvp|room|lobby|realtime|websocket)\b|联机|多人|房间|实时对战|好友开黑/i;
const MCP_SECRETS_MENTION_RE = /\b(?:mcp|cli|secret|secrets|api\s*key|token|env|webhook|external\s*service)\b|密钥|环境变量|外部服务|外部调用/i;
const SECURITY_MENTION_RE = /\b(?:security|rls|policy|policies|leak|audit|compliance|privacy|safety)\b|安全|隐私|权限策略|合规|防作弊检查/i;
const REMOTE_CLOUD_MENTION_RE = /\b(?:push\s*supabase|remote\s*supabase|byok|production\s*cloud|live\s*server|docker|port|stack)\b|远程|正式云端|线上环境|生产环境/i;
const TRAILER_MENTION_RE = /\b(?:trailer|teaser|promo\s*video|video\s*preview|record\s*gameplay|short\s*video)\b|预告片|宣传片|推广视频|短视频|录屏/i;
const PITCH_DECK_MENTION_RE = /\b(?:ppt|slides|slide\s*deck|pitch\s*deck|presentation)\b|PPT|演示稿|路演|介绍幻灯片/i;
const SHOWCASE_PAGE_MENTION_RE = /\b(?:landing\s*page|showcase\s*page|promo\s*page|website|share\s*page)\b|宣传页|落地页|官网|展示页/i;
const EXPORT_MENTION_RE = /\b(?:export\s*zip|download\s*zip|package|build\s*zip|bundle)\b|导出|压缩包|打包下载/i;
const PUBLISH_MENTION_RE = /\b(?:publish|deploy|share\s*link|launch|release|wechat|douyin)\b|发布|上线|分享链接|上架/i;
const AUDIO_ART_MENTION_RE = /\b(?:sfx|sound|audio|bgm|music|sprite|shader|particle|juice|vfx)\b|音效|配乐|美术|特效|打击感/i;
const GAMEPLAY_MENTION_RE = /\b(?:gameplay|difficulty|level|boss|controls|tutorial|fps|balance|hud|feel)\b|玩法|关卡|手感|难度|教程|操作|平衡/i;

const hasActiveCloudBackend = (backend?: GameBackendSummary | null): boolean => Boolean(
  backend && ((typeof backend.provider === 'string' && backend.provider !== 'none') || backend.ai?.enabled),
);

function detectPlatformLabel(text: string, publishState?: WorkflowPublishState | null, locale = 'en'): string {
  const pid = publishState?.platformId?.toLowerCase();
  if (pid === 'wechat' || /微信小游戏|\bwechat\b/i.test(text)) {
    return isZh(locale) ? '微信小游戏' : 'WeChat Mini Game';
  }
  if (pid === 'douyin' || /抖音小游戏|\bdouyin\b|\btiktok\b/i.test(text)) {
    return isZh(locale) ? '抖音小游戏' : 'Douyin / TikTok Mini Game';
  }
  if (/网页|H5|\bweb\b|\bbrowser\b/i.test(text)) {
    return isZh(locale) ? '网页 / 移动 H5' : 'Web / Mobile H5';
  }
  return '';
}

function detectArchitecture(backend: GameBackendSummary | null | undefined, allText: string): GameArchitectureChoice {
  if (hasActiveCloudBackend(backend)) return 'fullstack';
  if (FRONTEND_ARCH_RE.test(allText) && !CLOUD_MENTION_RE.test(allText)) return 'frontend';
  return 'undecided';
}

export const WORKFLOW_GRAPH: Record<WorkflowNodeId, WorkflowNodeDefinition> = {
  // ---------------- Dynamic Turn Nodes (populated via extractTurnDirectSuggestions) ----------------
  turn_explicit_reply: {
    id: 'turn_explicit_reply',
    domain: 'game',
    stage: 0,
    label: 'Confirm & continue',
    icon: 'check-line',
    tone: 'accent',
    requires: [],
    next: [],
    detectCompleted: () => true,
    buildQuery: ctx => (isZh(ctx.locale) ? '确认完成，请继续下一步。' : 'Confirmed — please continue to the next step.'),
    reason: 'turn_explicit_reply',
  },
  turn_publish_continue: {
    id: 'turn_publish_continue',
    domain: 'game',
    stage: 6,
    label: 'Continue publishing step',
    icon: 'upload-2-line',
    tone: 'accent',
    requires: [],
    next: [],
    detectCompleted: () => true,
    buildQuery: ctx => (isZh(ctx.locale) ? '当前发布步骤已完成，请带我进入下一步。' : 'I completed this publishing step — please guide me to the next one.'),
    reason: 'turn_publish_step',
  },
  turn_publish_help: {
    id: 'turn_publish_help',
    domain: 'game',
    stage: 6,
    label: 'Need help with this step',
    icon: 'error-warning-line',
    tone: 'neutral',
    requires: [],
    next: [],
    detectCompleted: () => true,
    buildQuery: ctx => (isZh(ctx.locale) ? '当前这一步我不太确定怎么操作，请给我更详细的分步指引和截图位置说明。' : 'I need clearer step-by-step guidance for this publishing step — what should I click next?'),
    reason: 'turn_publish_help',
  },
  turn_assistant_offer: {
    id: 'turn_assistant_offer',
    domain: 'game',
    stage: 0,
    label: 'Try suggested upgrade',
    icon: 'sparkling-line',
    tone: 'accent',
    requires: [],
    next: [],
    detectCompleted: () => true,
    buildQuery: ctx => (isZh(ctx.locale) ? '就按你刚才建议的方向继续优化实现。' : 'Go ahead with the upgrade you just suggested.'),
    reason: 'turn_assistant_offer',
  },

  // ---------------- Stage 0: Ideation & Core Concept ----------------
  game_idea_brainstorm: {
    id: 'game_idea_brainstorm',
    domain: 'game',
    stage: 0,
    label: 'Pick a hit game idea',
    icon: 'sparkling-line',
    tone: 'accent',
    requires: [],
    next: ['game_params_controls_style', 'game_platform_target', 'game_playable_mvp'],
    detectCompleted: ctx =>
      ctx.artifacts.some(a => a.kind === 'game-project')
      || ctx.allConversationText.length > 40,
    detectMentioned: ctx => /\b(?:idea|concept|brainstorm|what\s+game|genre)\b|想法|点子|做什么游戏|题材/i.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? '帮我推荐 3 个上手简单、容易上头且适合变现的小游戏创意（包含核心玩法、适合平台与变现点），我点选一个直接开始做。'
      : 'Suggest 3 catchy, easy-to-play mini-game ideas with strong replay and earning potential so I can pick one and start building.'),
    reason: 'stage_0_ideation',
  },
  game_idea_twist: {
    id: 'game_idea_twist',
    domain: 'game',
    stage: 1,
    label: 'Add a fun gameplay twist',
    icon: 'sparkling-line',
    requires: ['game_playable_mvp'],
    repeatable: true,
    cooldownPattern: IDEA_TWIST_MENTION_RE,
    next: ['game_params_controls_style', 'game_params_monetization', 'game_polish_gameplay'],
    detectCompleted: ctx => IDEA_TWIST_MENTION_RE.test(ctx.allConversationText) && ctx.turnCount >= 3,
    detectMentioned: ctx => IDEA_TWIST_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `给${nameSuffix(ctx)}加入一个让人想一直“再来一局”的特色玩法机制（例如合成进化、随机强化三选一、连击狂热或限时 Boss 挑战）。`
      : `Add a fresh "one more try" gameplay twist to${nameSuffixEn(ctx)} such as combo fever, random upgrade picks, evolutions, or a surprise boss wave.`),
    reason: 'stage_0_twist',
  },

  // ---------------- Stage 1: Parameters, Visuals & Monetization ----------------
  game_params_controls_style: {
    id: 'game_params_controls_style',
    domain: 'game',
    stage: 1,
    label: 'Set screen, art style & controls',
    icon: 'settings-3-line',
    requires: [],
    repeatable: true,
    cooldownPattern: PARAMS_STYLE_MENTION_RE,
    next: ['game_playable_mvp', 'game_params_monetization', 'game_platform_target'],
    detectCompleted: ctx =>
      PARAMS_STYLE_MENTION_RE.test(ctx.allConversationText)
      && ctx.artifacts.some(a => a.kind === 'game-project'),
    detectMentioned: ctx => PARAMS_STYLE_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `帮我调整${nameSuffix(ctx)}的关键参数：适配手机竖屏单手操作、升级整体美术风格配色，并把单局节奏控制在 60 秒左右更易上头。`
      : `Tune the key settings of${nameSuffixEn(ctx)}: optimize screen layout and one-hand controls, upgrade the visual art style, and pace each round around 60 seconds.`),
    reason: 'stage_1_parameters',
  },
  game_params_monetization: {
    id: 'game_params_monetization',
    domain: 'game',
    stage: 2,
    label: 'Add rewards & earning loop',
    icon: 'flashlight-line',
    tone: 'accent',
    requires: ['game_playable_mvp'],
    cooldownPattern: MONETIZATION_MENTION_RE,
    next: ['game_platform_target', 'game_cloud_enable', 'game_publish_ship'],
    detectCompleted: ctx => MONETIZATION_MENTION_RE.test(ctx.allConversationText),
    detectMentioned: ctx => MONETIZATION_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.artifacts.some(a => a.kind === 'game-project') && !MONETIZATION_MENTION_RE.test(ctx.allConversationText) ? 14 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}设计自然不打扰的商业化变现循环：加入看激励广告复活、双倍金币领取、皮肤/道具解锁和每日签到奖励，让小游戏具备变现能力。`
      : `Design a player-friendly earning loop for${nameSuffixEn(ctx)}: add rewarded-ad revives, double-coin bonuses, unlockable skins or upgrades, and daily check-in rewards.`),
    reason: 'stage_1_monetization',
  },

  // ---------------- Stage 2: Target Platform ----------------
  game_platform_target: {
    id: 'game_platform_target',
    domain: 'game',
    stage: 2,
    label: 'Adapt for WeChat, Douyin or Web',
    icon: 'layout-line',
    requires: ['game_playable_mvp'],
    cooldownPattern: PLATFORM_MENTION_RE,
    next: ['game_arch_pure_frontend', 'game_cloud_enable', 'game_publish_ship'],
    detectCompleted: ctx => Boolean(ctx.targetPlatformLabel || ctx.publishState?.platformId),
    detectMentioned: ctx => PLATFORM_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.artifacts.some(a => a.kind === 'game-project') && !ctx.targetPlatformLabel ? 12 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `帮我为${nameSuffix(ctx)}确定目标发布平台（微信小游戏、抖音小游戏或网页 H5），并自动做好刘海屏安全区、触控手势、包体大小和分享能力适配。`
      : `Help choose the best target platform for${nameSuffixEn(ctx)} (WeChat Mini Game, Douyin/TikTok, or mobile Web) and adapt touch controls, safe areas, and bundle limits.`),
    reason: 'stage_2_platform',
  },

  // ---------------- Stage 3: Tech Architecture (Pure Frontend vs Full-Stack) ----------------
  game_arch_pure_frontend: {
    id: 'game_arch_pure_frontend',
    domain: 'game',
    stage: 3,
    label: 'Keep lightweight offline mode',
    icon: 'flashlight-line',
    requires: ['game_playable_mvp'],
    next: ['game_polish_gameplay', 'game_export_package', 'game_publish_ship'],
    detectCompleted: ctx => ctx.architecture === 'frontend' || ctx.architecture === 'fullstack',
    detectMentioned: ctx => FRONTEND_ARCH_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.architecture === 'undecided' ? 4 : -100),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `将${nameSuffix(ctx)}保持为纯前端轻量单机模式（零后端依赖、首屏秒开、本地自动记录最高分与解锁进度），方便快速导出分享或投放。`
      : `Keep${nameSuffixEn(ctx)} as a fast, zero-server offline game with instant loading and local progress saving so it is effortless to share or embed.`),
    reason: 'stage_3_arch_frontend',
  },
  game_cloud_enable: {
    id: 'game_cloud_enable',
    domain: 'game',
    stage: 3,
    label: 'Turn on online data & cloud',
    icon: 'cloud-line',
    tone: 'accent',
    requires: ['game_playable_mvp'],
    next: [
      'game_auth_players',
      'game_storage_buckets',
      'game_ai_gateway',
      'game_multiplayer_rooms',
      'game_secrets_mcp_bind',
    ],
    detectCompleted: ctx => hasActiveCloudBackend(ctx.gameBackend),
    detectMentioned: ctx => CLOUD_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.architecture === 'undecided' ? 10 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `将${nameSuffix(ctx)}升级为全栈模式并开启云端服务与在线数据库，让我可以继续接入用户登录、云端存档和全服排行榜等在线功能。`
      : `Upgrade${nameSuffixEn(ctx)} to full-stack mode by turning on online cloud services and data storage so I can add user accounts, saved progress, and leaderboards.`),
    reason: 'cloud_prerequisite',
  },

  // ---------------- Stage 4: Build & Polish Playability ----------------
  game_playable_mvp: {
    id: 'game_playable_mvp',
    domain: 'game',
    stage: 1,
    label: 'Build playable version',
    icon: 'gamepad-line',
    tone: 'accent',
    requires: [],
    next: [
      'game_polish_gameplay',
      'game_art_audio',
      'game_params_monetization',
      'game_platform_target',
      'game_arch_pure_frontend',
      'game_cloud_enable',
      'game_trailer',
      'game_publish_ship',
    ],
    detectCompleted: ctx =>
      ctx.artifacts.some(a => a.kind === 'game-project')
      || ctx.recentToolNames.some(n => n.includes('game_create') || n.includes('game_update') || n.includes('game_validate')),
    detectMentioned: ctx => /\b(?:create|build|prototype|game|playable)\b|创建|制作|小游戏|玩法原型/i.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `基于当前想法，为${nameSuffix(ctx)}做出第一个可以直接试玩的完整版本。`
      : `Build a first playable version of${nameSuffixEn(ctx)} that I can try right away.`),
    reason: 'entry_milestone',
  },
  game_fix_errors: {
    id: 'game_fix_errors',
    domain: 'game',
    stage: 1,
    label: 'Fix issues & retry',
    icon: 'error-warning-line',
    tone: 'warn',
    requires: [],
    repeatable: true,
    next: ['game_polish_gameplay', 'game_cloud_enable', 'game_publish_ship'],
    detectCompleted: () => false,
    detectMentioned: ctx => ctx.hasErrorState || /\b(?:error|bug|fail|crash|fix|broken)\b|报错|失败|修复|异常/i.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.hasErrorState ? 80 : -100),
    buildQuery: ctx => {
      if (ctx.isCancelled) {
        return isZh(ctx.locale)
          ? `从刚才暂停的地方继续完成${nameSuffix(ctx)}剩下的制作和检查。`
          : `Continue from where we paused and finish building and checking${nameSuffixEn(ctx)}.`;
      }
      return isZh(ctx.locale)
        ? `帮我排查并修复${nameSuffix(ctx)}刚才出现的问题，修好后重新确认可以正常运行。`
        : `Find and fix the issues that just came up in${nameSuffixEn(ctx)}, then make sure it runs smoothly.`;
    },
    reason: 'error_recovery',
  },
  game_polish_gameplay: {
    id: 'game_polish_gameplay',
    domain: 'game',
    stage: 4,
    label: 'Improve gameplay & balance',
    icon: 'flashlight-line',
    requires: ['game_playable_mvp'],
    repeatable: true,
    cooldownPattern: GAMEPLAY_MENTION_RE,
    next: ['game_art_audio', 'game_params_monetization', 'game_cloud_enable', 'game_trailer', 'game_publish_ship'],
    detectCompleted: ctx =>
      ctx.artifacts.some(a => a.kind === 'game-project') && /\b(?:polished|tuned|balanced|waves|levels)\b|已优化手感|关卡曲线/i.test(ctx.allConversationText),
    detectMentioned: ctx => GAMEPLAY_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `帮我打磨${nameSuffix(ctx)}的操作体验、新手引导和难度曲线，让玩家一打开就懂怎么玩、越玩越爽。`
      : `Polish the controls, first-run onboarding, and difficulty curve of${nameSuffixEn(ctx)} so it feels great and intuitive from the first try.`),
    reason: 'gameplay_iteration',
  },
  game_art_audio: {
    id: 'game_art_audio',
    domain: 'game',
    stage: 4,
    label: 'Add sound & visual effects',
    icon: 'music-2-line',
    requires: ['game_playable_mvp'],
    cooldownPattern: AUDIO_ART_MENTION_RE,
    next: ['game_polish_gameplay', 'game_params_monetization', 'game_trailer', 'game_publish_ship'],
    detectCompleted: ctx =>
      ctx.artifacts.some(a => a.kind === 'asset-audio' || a.kind === 'asset-image')
      || /\b(?:added\s+sfx|audio\s+tracks|sound\s+effects)\b|已接入音效|已生成配乐/i.test(ctx.allConversationText),
    detectMentioned: ctx => AUDIO_ART_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}配上合适的背景音乐、点击和得分音效以及更生动的命中动画特效。`
      : `Add fitting background music, crisp sound effects, and lively visual effects to${nameSuffixEn(ctx)}.`),
    reason: 'sensory_upgrade',
  },

  // ---------------- Stage 5: Full-Stack Online Capabilities ----------------
  game_auth_players: {
    id: 'game_auth_players',
    domain: 'game',
    stage: 4,
    label: 'Add user login & profiles',
    icon: 'group-line',
    requires: ['game_cloud_enable'],
    cooldownPattern: AUTH_MENTION_RE,
    next: ['game_cloud_saves', 'game_leaderboard_anticheat', 'game_security_audit'],
    detectCompleted: ctx => Boolean(
      hasActiveCloudBackend(ctx.gameBackend)
      && (
        (ctx.gameBackend?.counts?.players ?? 0) > 0
        || (Boolean(ctx.gameBackend?.capabilities?.auth) && AUTH_MENTION_RE.test(ctx.allConversationText))
      ),
    ),
    detectMentioned: ctx => AUTH_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (hasActiveCloudBackend(ctx.gameBackend) && (ctx.gameBackend?.counts?.players ?? 0) === 0 ? 18 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}加入免注册直接试玩和邮箱登录功能，用户登录后自动保留之前的历史成绩和个人资料。`
      : `Add instant guest play plus email sign-up and sign-in to${nameSuffixEn(ctx)}, keeping players' profiles and past progress when they sign in.`),
    reason: 'auth_foundation',
  },
  game_cloud_saves: {
    id: 'game_cloud_saves',
    domain: 'game',
    stage: 5,
    label: 'Save player progress',
    icon: 'stack-line',
    requires: ['game_auth_players'],
    cooldownPattern: SAVES_MENTION_RE,
    next: ['game_leaderboard_anticheat', 'game_security_audit', 'game_publish_ship'],
    detectCompleted: ctx => Boolean(
      hasActiveCloudBackend(ctx.gameBackend)
      && ((ctx.gameBackend?.counts?.saves ?? 0) > 0 || (SAVES_MENTION_RE.test(ctx.allConversationText) && Boolean(ctx.gameBackend?.capabilities?.database))),
    ),
    detectMentioned: ctx => SAVES_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => ((ctx.gameBackend?.counts?.saves ?? 0) === 0 ? 14 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}加上云端自动存档，让玩家换设备或刷新页面后都能接着上次的进度和道具继续玩。`
      : `Add automatic cloud progress saving to${nameSuffixEn(ctx)} so players keep their levels, items, and progress across refreshes and devices.`),
    reason: 'persistence_downstream',
  },
  game_leaderboard_anticheat: {
    id: 'game_leaderboard_anticheat',
    domain: 'game',
    stage: 5,
    label: 'Add global leaderboard',
    icon: 'check-line',
    requires: ['game_auth_players'],
    cooldownPattern: LEADERBOARD_MENTION_RE,
    next: ['game_cloud_saves', 'game_security_audit', 'game_publish_ship'],
    detectCompleted: ctx => Boolean(
      hasActiveCloudBackend(ctx.gameBackend)
      && ((ctx.gameBackend?.counts?.leaderboard ?? 0) > 0 || (ctx.gameBackend?.counts?.runs ?? 0) > 0),
    ),
    detectMentioned: ctx => LEADERBOARD_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => ((ctx.gameBackend?.counts?.leaderboard ?? 0) === 0 ? 16 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}添加一个公平防刷分的全服排行榜，展示实时排名和玩家自己的历史最高分。`
      : `Add a fair global leaderboard to${nameSuffixEn(ctx)} with server-side score protection, live rankings, and each player's personal best.`),
    reason: 'competition_downstream',
  },
  game_storage_buckets: {
    id: 'game_storage_buckets',
    domain: 'game',
    stage: 4,
    label: 'Add image & file uploads',
    icon: 'folder-3-line',
    requires: ['game_cloud_enable'],
    cooldownPattern: STORAGE_MENTION_RE,
    next: ['game_security_audit', 'game_secrets_mcp_bind', 'game_publish_ship'],
    detectCompleted: ctx => Boolean((ctx.gameBackend?.storage?.buckets?.length ?? 0) > 0),
    detectMentioned: ctx => STORAGE_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}开启云端文件存储，支持玩家上传和展示自定义头像、截图或素材文件。`
      : `Set up cloud file storage for${nameSuffixEn(ctx)} so users can upload and display custom avatars, screenshots, or files.`),
    reason: 'storage_capability',
  },
  game_ai_gateway: {
    id: 'game_ai_gateway',
    domain: 'game',
    stage: 4,
    label: 'Add AI assistant & characters',
    icon: 'sparkling-line',
    requires: ['game_cloud_enable'],
    cooldownPattern: AI_MENTION_RE,
    next: ['game_secrets_mcp_bind', 'game_security_audit', 'game_publish_ship'],
    detectCompleted: ctx => Boolean(ctx.gameBackend?.ai?.enabled && ctx.gameBackend.ai.provider !== 'none'),
    detectMentioned: ctx => AI_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}接入内置 AI 能力，加上智能过关提示或会互动聊天的 AI 角色。`
      : `Add built-in AI features to${nameSuffixEn(ctx)}, such as smart gameplay hints or interactive AI characters.`),
    reason: 'ai_capability',
  },
  game_multiplayer_rooms: {
    id: 'game_multiplayer_rooms',
    domain: 'game',
    stage: 4,
    label: 'Add multiplayer rooms',
    icon: 'plug-line',
    requires: ['game_cloud_enable'],
    cooldownPattern: MULTIPLAYER_MENTION_RE,
    next: ['game_security_audit', 'game_publish_ship'],
    detectCompleted: ctx => Boolean(ctx.gameBackend?.multiplayer?.enabled),
    detectMentioned: ctx => MULTIPLAYER_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}加上多人联机房间功能，让好友可以开房邀请并实时同屏游玩。`
      : `Add multiplayer rooms to${nameSuffixEn(ctx)} so friends can join the same room and play together in real time.`),
    reason: 'multiplayer_capability',
  },
  game_secrets_mcp_bind: {
    id: 'game_secrets_mcp_bind',
    domain: 'game',
    stage: 5,
    label: 'Connect keys & external services',
    icon: 'lock-line',
    requires: ['game_cloud_enable'],
    cooldownPattern: MCP_SECRETS_MENTION_RE,
    next: ['game_security_audit', 'game_remote_deploy_cloud', 'game_publish_ship'],
    detectCompleted: ctx => Boolean(
      (ctx.gameBackend?.secretsCount ?? 0) > 0
      || (ctx.gameBackend?.binding?.activeKeyCount ?? 0) > 0,
    ),
    detectMentioned: ctx => MCP_SECRETS_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `帮我安全配置${nameSuffix(ctx)}所需的第三方密钥，并生成供外部工具或自动化服务调用的项目接入凭证。`
      : `Help me safely configure private keys for${nameSuffixEn(ctx)} and set up project access credentials for external integrations.`),
    reason: 'secrets_mcp_binding',
  },
  game_security_audit: {
    id: 'game_security_audit',
    domain: 'game',
    stage: 5,
    label: 'Check data privacy & safety',
    icon: 'shield-check-line',
    requires: ['game_auth_players'],
    softRequires: ['game_cloud_saves', 'game_leaderboard_anticheat'],
    cooldownPattern: SECURITY_MENTION_RE,
    next: ['game_remote_deploy_cloud', 'game_publish_ship', 'game_trailer'],
    detectCompleted: ctx => Boolean(
      ctx.gameBackend?.rlsEnabled
      && ctx.recentToolNames.some(n => n.includes('validate') || n.includes('check')),
    ),
    detectMentioned: ctx => SECURITY_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `帮我全面检查${nameSuffix(ctx)}的数据安全：确认没有暴露私密密钥、每个用户只能修改自己的数据，且排行榜分数可靠。`
      : `Check data privacy and safety across${nameSuffixEn(ctx)}: make sure no private keys are exposed, users can only edit their own data, and scores are protected.`),
    reason: 'security_gate',
  },
  game_remote_deploy_cloud: {
    id: 'game_remote_deploy_cloud',
    domain: 'game',
    stage: 6,
    label: 'Connect live cloud server',
    icon: 'settings-3-line',
    requires: ['game_cloud_enable'],
    cooldownPattern: REMOTE_CLOUD_MENTION_RE,
    next: ['game_publish_ship', 'game_trailer', 'game_pitch_deck'],
    detectCompleted: ctx => Boolean(ctx.gameBackend?.provider === 'supabase' && ctx.gameBackend.projectUrl),
    detectMentioned: ctx => REMOTE_CLOUD_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.gameBackend?.runtime?.state === 'prerequisites_missing' ? 22 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `请先读取当前游戏${nameSuffix(ctx)}的本地云端配置并参考 docs/supabase-cloud-setup.zh-CN.md，可直接在右侧浏览器打开 Supabase 控制台（或配合 Computer Use）用傻瓜化、一次一步的方式带我完成配置：引导点击顶部绿色 Connect → Framework → .env.local，并利用 Quick Paste 一键自动填充与推送建表。`
      : `Inspect${nameSuffixEn(ctx)}'s current local Cloud configuration and follow docs/supabase-cloud-setup.md, opening Supabase Console side-by-side (or assisting via Computer Use) to guide me one foolproof step at a time using the top green Connect -> Framework -> .env.local flow and Quick Paste auto-fill.`),
    reason: 'production_cloud_push',
  },

  // ---------------- Stage 6: Share, Publish, Export & Growth Assets (Video / PPT / Web) ----------------
  game_publish_ship: {
    id: 'game_publish_ship',
    domain: 'game',
    stage: 6,
    label: 'Publish & share',
    icon: 'upload-2-line',
    tone: 'accent',
    requires: ['game_playable_mvp'],
    softRequires: ['game_security_audit', 'game_polish_gameplay', 'game_platform_target'],
    cooldownPattern: PUBLISH_MENTION_RE,
    next: ['game_trailer', 'game_pitch_deck', 'game_showcase_page', 'game_export_package'],
    detectCompleted: ctx => ctx.hasPublished,
    detectMentioned: ctx => PUBLISH_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => {
      const target = ctx.targetPlatformLabel;
      if (isZh(ctx.locale)) {
        return target
          ? `帮我把${nameSuffix(ctx)}做一次完整的发布前检查，并带我发布到${target}同时生成可分享试玩链接。`
          : `帮我把${nameSuffix(ctx)}做一次完整的发布前检查，确认功能正常后生成可分享链接或上架到小游戏平台。`;
      }
      return target
        ? `Run a full pre-launch check on${nameSuffixEn(ctx)} and guide publishing it to ${target} with a shareable play link.`
        : `Run a full pre-launch check on${nameSuffixEn(ctx)} and get it ready to publish or share with a link.`;
    },
    reason: 'release_milestone',
  },
  game_export_package: {
    id: 'game_export_package',
    domain: 'game',
    stage: 6,
    label: 'Export playable package',
    icon: 'download-2-line',
    requires: ['game_playable_mvp'],
    softRequires: ['game_platform_target', 'game_publish_ship'],
    cooldownPattern: EXPORT_MENTION_RE,
    next: ['game_trailer', 'game_pitch_deck'],
    detectCompleted: ctx => Boolean(ctx.publishState?.packageReady),
    detectMentioned: ctx => EXPORT_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}检查资源完整性并打包导出干净的离线压缩包，方便我自己部署或上传到各小游戏后台。`
      : `Verify all assets in${nameSuffixEn(ctx)} and export a clean standalone downloadable package ready for hosting or platform upload.`),
    reason: 'export_milestone',
  },
  game_trailer: {
    id: 'game_trailer',
    domain: 'game',
    stage: 6,
    label: 'Create promo video',
    icon: 'film-line',
    requires: ['game_playable_mvp'],
    softRequires: ['game_polish_gameplay', 'game_art_audio', 'game_publish_ship'],
    cooldownPattern: TRAILER_MENTION_RE,
    next: ['game_pitch_deck', 'game_showcase_page', 'game_publish_ship'],
    detectCompleted: ctx => ctx.hasTrailer,
    detectMentioned: ctx => TRAILER_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.hasPublished ? 16 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}录制一段精彩实机画面，剪辑成适合发抖音、视频号或海外短视频平台的推广宣传视频（带字幕与节奏配乐）。`
      : `Record real gameplay highlights and create an energetic promotional short video with captions and music for${nameSuffixEn(ctx)}.`),
    reason: 'showcase_media',
  },
  game_pitch_deck: {
    id: 'game_pitch_deck',
    domain: 'game',
    stage: 6,
    label: 'Create pitch deck slides',
    icon: 'slideshow-line',
    requires: ['game_playable_mvp'],
    softRequires: ['game_params_monetization', 'game_publish_ship'],
    cooldownPattern: PITCH_DECK_MENTION_RE,
    next: ['game_trailer', 'game_showcase_page'],
    detectCompleted: ctx => ctx.hasPitchDeck,
    detectMentioned: ctx => PITCH_DECK_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.hasPublished ? 12 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}生成一套精美的项目介绍演示幻灯片（包含玩法亮点、目标平台、留存与变现设计以及试玩展示）。`
      : `Create a polished pitch deck presentation for${nameSuffixEn(ctx)} covering gameplay highlights, target platforms, monetization loop, and live preview.`),
    reason: 'growth_pitch_deck',
  },
  game_showcase_page: {
    id: 'game_showcase_page',
    domain: 'game',
    stage: 6,
    label: 'Create game promo page',
    icon: 'layout-line',
    requires: ['game_playable_mvp'],
    softRequires: ['game_publish_ship', 'game_trailer'],
    cooldownPattern: SHOWCASE_PAGE_MENTION_RE,
    next: ['game_trailer', 'game_pitch_deck'],
    detectCompleted: ctx => ctx.hasShowcasePage,
    detectMentioned: ctx => SHOWCASE_PAGE_MENTION_RE.test(ctx.recentTurnText),
    dynamicBoost: ctx => (ctx.hasPublished ? 10 : 0),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}制作一个高颜值的宣传落地页，放上封面视觉、核心卖点、试玩入口和分享引导，方便直接发给玩家或合作方。`
      : `Create a sleek promotional landing page for${nameSuffixEn(ctx)} with artwork, key highlights, instant play button, and sharing links.`),
    reason: 'growth_showcase_page',
  },

  // ---------------- Playable Ad (Offline Only) ----------------
  ad_playable_mvp: {
    id: 'ad_playable_mvp',
    domain: 'playable-ad',
    stage: 1,
    label: 'Create instant playable preview',
    icon: 'gamepad-line',
    requires: [],
    next: ['ad_hook_tutorial', 'ad_endcard_cta', 'ad_publish_bundle'],
    detectCompleted: ctx => ctx.artifacts.some(a => a.kind === 'game-project'),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `确保${nameSuffix(ctx)}无需联网就能秒开试玩，方便直接投放到互动广告平台。`
      : `Make sure${nameSuffixEn(ctx)} works completely offline and starts playing instantly.`),
    reason: 'playable_ad_entry',
  },
  ad_hook_tutorial: {
    id: 'ad_hook_tutorial',
    domain: 'playable-ad',
    stage: 2,
    label: 'Improve opening tutorial',
    icon: 'flashlight-line',
    requires: ['ad_playable_mvp'],
    next: ['ad_endcard_cta', 'ad_publish_bundle'],
    detectCompleted: ctx => /\b(?:hand\s+tutorial|first\s+3\s*seconds)\b|手势引导|三秒吸睛/i.test(ctx.allConversationText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `优化${nameSuffix(ctx)}开场前 3 秒的动画吸引力和手势提示，让用户一看就知道怎么点击上手。`
      : `Make the first 3 seconds and onboarding hand prompt in${nameSuffixEn(ctx)} immediately clear and engaging.`),
    reason: 'ad_conversion_hook',
  },
  ad_endcard_cta: {
    id: 'ad_endcard_cta',
    domain: 'playable-ad',
    stage: 3,
    label: 'Improve download end screen',
    icon: 'sparkling-line',
    requires: ['ad_playable_mvp'],
    next: ['ad_publish_bundle'],
    detectCompleted: ctx => /\b(?:end[- ]?card|cta\s+button)\b|结束页|下载按钮/i.test(ctx.allConversationText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `优化${nameSuffix(ctx)}试玩结束后的展示画面和引导下载按钮设计，提高用户点击转化率。`
      : `Upgrade the ending screen and download button presentation in${nameSuffixEn(ctx)} to drive more installs.`),
    reason: 'ad_endcard',
  },
  ad_publish_bundle: {
    id: 'ad_publish_bundle',
    domain: 'playable-ad',
    stage: 4,
    label: 'Check & export ad package',
    icon: 'upload-2-line',
    tone: 'accent',
    requires: ['ad_playable_mvp'],
    softRequires: ['ad_hook_tutorial', 'ad_endcard_cta'],
    next: [],
    detectCompleted: ctx => ctx.hasPublished,
    buildQuery: ctx => (isZh(ctx.locale)
      ? `帮我检查${nameSuffix(ctx)}是否满足纯离线运行与文件大小要求，并准备好可导出的试玩压缩包。`
      : `Check that${nameSuffixEn(ctx)} meets offline and file-size limits, then prepare the export package.`),
    reason: 'ad_release',
  },

  // ---------------- Design Studio ----------------
  design_created: {
    id: 'design_created',
    domain: 'design',
    stage: 1,
    label: 'Create first page draft',
    icon: 'layout-line',
    requires: [],
    next: ['design_visual_polish', 'design_interactive_states', 'design_brand_kit', 'design_publish_share'],
    detectCompleted: ctx => ctx.artifacts.some(a => a.kind === 'design-project'),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `基于当前要求，先为${nameSuffix(ctx)}做出一版完整可点击的页面初稿。`
      : `Create a clean interactive first draft for${nameSuffixEn(ctx)}.`),
    reason: 'design_entry',
  },
  design_visual_polish: {
    id: 'design_visual_polish',
    domain: 'design',
    stage: 2,
    label: 'Polish layout & mobile view',
    icon: 'palette-line',
    requires: ['design_created'],
    repeatable: true,
    next: ['design_interactive_states', 'design_brand_kit', 'design_publish_share'],
    detectCompleted: () => false,
    detectMentioned: ctx => /\b(?:layout|spacing|typography|responsive|mobile|dark\s*mode|theme)\b|排版|间距|响应式|深色模式|配色/i.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `帮我美化和调整${nameSuffix(ctx)}的版面排版，确保电脑和手机屏幕上浏览都清晰好看。`
      : `Refine the layout spacing and typography of${nameSuffixEn(ctx)} so it looks great on both desktop and mobile.`),
    reason: 'design_polish',
  },
  design_interactive_states: {
    id: 'design_interactive_states',
    domain: 'design',
    stage: 3,
    label: 'Add clicks & animations',
    icon: 'flashlight-line',
    requires: ['design_created'],
    next: ['design_publish_share'],
    detectCompleted: ctx => /\b(?:interactive\s*states|micro-interaction)\b|交互状态/i.test(ctx.allConversationText),
    detectMentioned: ctx => /\b(?:hover|modal|form|tab|filter|state|animation)\b|悬停|弹窗|表单|交互|筛选/i.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}补全按钮点击反馈、标签切换、弹窗提示和顺滑的过渡动画效果。`
      : `Add responsive click feedback, tab switches, helpful empty states, and smooth transitions to${nameSuffixEn(ctx)}.`),
    reason: 'design_interactivity',
  },
  design_brand_kit: {
    id: 'design_brand_kit',
    domain: 'design',
    stage: 3,
    label: 'Match brand colors & fonts',
    icon: 'sparkling-line',
    requires: ['design_created'],
    next: ['design_publish_share'],
    detectCompleted: ctx => ctx.artifacts.some(a => a.kind === 'brand-kit'),
    detectMentioned: ctx => /\b(?:brand|logo|font|palette)\b|品牌|Logo|字体|色板/i.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `把${nameSuffix(ctx)}的主题配色、字体风格和品牌视觉元素统一起来。`
      : `Apply a consistent brand color palette, typography, and visual style across${nameSuffixEn(ctx)}.`),
    reason: 'design_brand',
  },
  design_publish_share: {
    id: 'design_publish_share',
    domain: 'design',
    stage: 4,
    label: 'Publish & share page',
    icon: 'upload-2-line',
    tone: 'accent',
    requires: ['design_created'],
    next: ['design_visual_polish'],
    detectCompleted: ctx => ctx.hasPublished,
    detectMentioned: ctx => PUBLISH_MENTION_RE.test(ctx.recentTurnText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `检查${nameSuffix(ctx)}的页面链接和图片显示是否正常，准备好在线分享或导出。`
      : `Check all links and visuals in${nameSuffixEn(ctx)} and get it ready to publish and share.`),
    reason: 'design_publish',
  },

  // ---------------- Motion / Video ----------------
  motion_project_created: {
    id: 'motion_project_created',
    domain: 'motion',
    stage: 1,
    label: 'Create video draft',
    icon: 'film-line',
    requires: [],
    next: ['motion_pacing_copy', 'motion_audio_voice', 'motion_export_render'],
    detectCompleted: ctx => ctx.artifacts.some(a => a.kind === 'motion-project' || a.kind === 'motion-export'),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}搭建第一版分镜与动态视频工程。`
      : `Create the first animated video draft for${nameSuffixEn(ctx)}.`),
    reason: 'motion_entry',
  },
  motion_pacing_copy: {
    id: 'motion_pacing_copy',
    domain: 'motion',
    stage: 2,
    label: 'Polish pacing & captions',
    icon: 'scissors-line',
    requires: ['motion_project_created'],
    repeatable: true,
    next: ['motion_audio_voice', 'motion_export_render'],
    detectCompleted: () => false,
    buildQuery: ctx => (isZh(ctx.locale)
      ? `帮我调整${nameSuffix(ctx)}的画面节奏、转场效果和文字标题排版，看起来更有节奏感。`
      : `Tighten scene timing, transitions, and on-screen titles in${nameSuffixEn(ctx)} so the pacing flows smoothly.`),
    reason: 'motion_editing',
  },
  motion_audio_voice: {
    id: 'motion_audio_voice',
    domain: 'motion',
    stage: 2,
    label: 'Add music & voiceover',
    icon: 'music-2-line',
    requires: ['motion_project_created'],
    next: ['motion_export_render'],
    detectCompleted: ctx => ctx.artifacts.some(a => a.kind === 'asset-audio'),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `为${nameSuffix(ctx)}配上合适的背景音乐和 AI 旁白配音，并对齐画面转场节奏。`
      : `Add fitting background music or voiceover to${nameSuffixEn(ctx)} and align it with scene cuts.`),
    reason: 'motion_audio',
  },
  motion_export_render: {
    id: 'motion_export_render',
    domain: 'motion',
    stage: 3,
    label: 'Export final video',
    icon: 'upload-2-line',
    tone: 'accent',
    requires: ['motion_project_created'],
    next: ['motion_pacing_copy'],
    detectCompleted: ctx => ctx.artifacts.some(a => a.kind === 'motion-export'),
    buildQuery: ctx => (isZh(ctx.locale)
      ? `检查${nameSuffix(ctx)}全部画面细节后，帮我导出最终的高清成品视频。`
      : `Review the final scenes and export the finished HD video for${nameSuffixEn(ctx)}.`),
    reason: 'motion_export',
  },

  // ---------------- Media Assets ----------------
  media_generated: {
    id: 'media_generated',
    domain: 'media',
    stage: 1,
    label: 'Create image or audio',
    icon: 'image-line',
    requires: [],
    next: ['media_variations', 'media_animate_video', 'media_use_in_project'],
    detectCompleted: ctx => ctx.artifacts.some(a =>
      a.kind === 'asset-image' || a.kind === 'asset-video' || a.kind === 'asset-audio' || a.kind === 'asset-3d',
    ),
    buildQuery: ctx => (isZh(ctx.locale) ? '生成高质量的图片或音视频素材。' : 'Generate crisp, ready-to-use image or audio assets.'),
    reason: 'media_entry',
  },
  media_variations: {
    id: 'media_variations',
    domain: 'media',
    stage: 2,
    label: 'Try more style variations',
    icon: 'palette-line',
    requires: ['media_generated'],
    repeatable: true,
    next: ['media_animate_video', 'media_use_in_project'],
    detectCompleted: () => false,
    buildQuery: ctx => (isZh(ctx.locale)
      ? '保留当前主角和构图，再多生成几个不同风格与配色的备选方案供挑选。'
      : 'Keep the same subject and generate 2-3 fresh style and color variations to choose from.'),
    reason: 'media_explore',
  },
  media_animate_video: {
    id: 'media_animate_video',
    domain: 'media',
    stage: 2,
    label: 'Turn into animated video',
    icon: 'film-line',
    requires: ['media_generated'],
    next: ['media_use_in_project'],
    detectCompleted: ctx => ctx.artifacts.some(a => a.kind === 'asset-video'),
    buildQuery: ctx => (isZh(ctx.locale)
      ? '基于刚刚生成的画面制作一段自然流畅的动态短视频。'
      : 'Bring the generated visual to life as a smooth short animated video clip.'),
    reason: 'media_motion',
  },
  media_use_in_project: {
    id: 'media_use_in_project',
    domain: 'media',
    stage: 3,
    label: 'Use in a game or page',
    icon: 'sparkling-line',
    tone: 'accent',
    requires: ['media_generated'],
    next: [],
    detectCompleted: ctx => ctx.artifacts.some(a => a.kind === 'game-project' || a.kind === 'design-project'),
    buildQuery: ctx => (isZh(ctx.locale)
      ? '直接把生成的素材放到一个可玩的小游戏或展示页面里预览效果。'
      : 'Use these generated assets right away inside an interactive mini-game or showcase page.'),
    reason: 'media_compose',
  },

  // ---------------- Coding & General ----------------
  coding_implemented: {
    id: 'coding_implemented',
    domain: 'coding',
    stage: 1,
    label: 'Build this feature',
    icon: 'code-s-slash-line',
    requires: [],
    next: ['coding_add_tests', 'coding_review_refactor', 'coding_docs_usage'],
    detectCompleted: ctx =>
      ctx.recentToolNames.some(n => n.includes('write') || n.includes('edit') || n.includes('command'))
      || ctx.hasFileChanges
      || ctx.artifacts.some(a => a.kind === 'workspace-file' || a.kind === 'web'),
    buildQuery: ctx => (isZh(ctx.locale) ? '继续完善并落地这个功能的完整实现。' : 'Continue building out and wiring up this feature.'),
    reason: 'coding_entry',
  },
  coding_add_tests: {
    id: 'coding_add_tests',
    domain: 'coding',
    stage: 2,
    label: 'Test & verify changes',
    icon: 'check-line',
    tone: 'accent',
    requires: ['coding_implemented'],
    repeatable: true,
    next: ['coding_review_refactor', 'coding_docs_usage'],
    detectCompleted: ctx => /\b(?:all\s+tests\s+passed|vitest|node\s+--test)\b|测试全部通过|单测通过/i.test(ctx.allConversationText),
    buildQuery: ctx => (isZh(ctx.locale)
      ? '帮我补充关键场景测试并完整跑一遍检查，确保所有改动都能稳定通过。'
      : 'Add tests for key scenarios and run a full verification check to make sure everything works cleanly.'),
    reason: 'coding_verify',
  },
  coding_review_refactor: {
    id: 'coding_review_refactor',
    domain: 'coding',
    stage: 2,
    label: 'Review & clean up',
    icon: 'shield-check-line',
    requires: ['coding_implemented'],
    next: ['coding_add_tests', 'coding_docs_usage'],
    detectCompleted: () => false,
    buildQuery: ctx => (isZh(ctx.locale)
      ? '帮我检查刚才改动里有没有遗漏的边界情况或多余逻辑，并整理干净。'
      : 'Review the recent changes for edge cases or unnecessary complexity and clean things up.'),
    reason: 'coding_quality',
  },
  coding_docs_usage: {
    id: 'coding_docs_usage',
    domain: 'coding',
    stage: 3,
    label: 'Write usage guide',
    icon: 'code-s-slash-line',
    requires: ['coding_implemented'],
    next: [],
    detectCompleted: () => false,
    buildQuery: ctx => (isZh(ctx.locale)
      ? '帮我把新增功能的使用方法、所需配置项和常见注意事项整理成一看就懂的说明文档。'
      : 'Summarize how to use the new feature, what settings are needed, and common examples in clear plain steps.'),
    reason: 'coding_docs',
  },

  general_answered: {
    id: 'general_answered',
    domain: 'general',
    stage: 1,
    label: 'Continue exploring',
    icon: 'sparkling-line',
    requires: [],
    next: ['general_deep_dive', 'general_build_prototype', 'general_action_plan'],
    detectCompleted: ctx => ctx.lastAssistantText.trim().length > 0,
    buildQuery: ctx => (isZh(ctx.locale) ? '围绕刚才的方向继续往下推进。' : 'Continue exploring this idea further.'),
    reason: 'general_entry',
  },
  general_recover_error: {
    id: 'general_recover_error',
    domain: 'general',
    stage: 1,
    label: 'Fix issues & continue',
    icon: 'error-warning-line',
    tone: 'warn',
    requires: [],
    repeatable: true,
    next: ['general_deep_dive', 'general_build_prototype'],
    detectCompleted: () => false,
    detectMentioned: ctx => ctx.hasErrorState,
    dynamicBoost: ctx => (ctx.hasErrorState ? 80 : -100),
    buildQuery: ctx => (isZh(ctx.locale)
      ? '帮我找出刚才中断或出错的原因并修好，接着把剩下的步骤做完。'
      : 'Find why things stopped or failed above, fix it, and finish the remaining steps.'),
    reason: 'general_recovery',
  },
  general_deep_dive: {
    id: 'general_deep_dive',
    domain: 'general',
    stage: 2,
    label: 'Compare options & details',
    icon: 'flashlight-line',
    requires: ['general_answered'],
    repeatable: true,
    next: ['general_build_prototype', 'general_action_plan'],
    detectCompleted: () => false,
    buildQuery: ctx => (isZh(ctx.locale)
      ? '用通俗直观的方式对比不同做法的优缺点、适用场景和需要注意的地方。'
      : 'Compare the practical pros, cons, and trade-offs of these options in plain terms.'),
    reason: 'general_depth',
  },
  general_build_prototype: {
    id: 'general_build_prototype',
    domain: 'general',
    stage: 2,
    label: 'Turn into working preview',
    icon: 'layout-line',
    tone: 'accent',
    requires: ['general_answered'],
    next: ['general_action_plan'],
    detectCompleted: () => false,
    buildQuery: ctx => (isZh(ctx.locale)
      ? '直接把刚才聊到的方案做成一个可以点开体验的可视化成品页面。'
      : 'Turn what we just discussed into a real working preview I can click through and try.'),
    reason: 'general_prototype',
  },
  general_action_plan: {
    id: 'general_action_plan',
    domain: 'general',
    stage: 3,
    label: 'Create step-by-step plan',
    icon: 'check-line',
    requires: ['general_answered'],
    next: [],
    detectCompleted: () => false,
    buildQuery: ctx => (isZh(ctx.locale)
      ? '按先后顺序帮我整理一份清晰好落地的分步行动清单。'
      : 'Give me a clear, step-by-step action plan ordered by what to do first.'),
    reason: 'general_plan',
  },
};

function messageText(msg: SuperAgentMessage): string {
  return typeof msg.text === 'string' ? msg.text : '';
}

function resolveWorkflowDomain(
  chat: SuperAgentChat | null,
  artifacts: SuperAgentArtifact[],
  toolNames: string[],
  allText: string,
): { domain: WorkflowDomain; isPlayableAd: boolean } {
  const isPlayableAd = artifacts.some(item => isPlayableAdArtifact(item));
  if (isPlayableAd) {
    return { domain: 'playable-ad', isPlayableAd: true };
  }
  const hasGameArtifact = artifacts.some(a => a.kind === 'game-project');
  if (
    hasGameArtifact
    || chat?.intent === 'game'
    || toolNames.some(name => name.includes('game_'))
  ) {
    return { domain: 'game', isPlayableAd: false };
  }
  if (
    artifacts.some(a => a.kind === 'design-project' || a.kind === 'brand-kit')
    || chat?.intent === 'design'
    || chat?.intent === 'website'
    || chat?.intent === 'slides'
    || chat?.intent === 'brand'
  ) {
    return { domain: 'design', isPlayableAd: false };
  }
  if (
    artifacts.some(a => a.kind === 'motion-project' || a.kind === 'motion-export')
    || chat?.intent === 'video'
  ) {
    return { domain: 'motion', isPlayableAd: false };
  }
  if (
    artifacts.some(a => a.kind === 'asset-image' || a.kind === 'asset-audio' || a.kind === 'asset-video' || a.kind === 'asset-3d')
    || chat?.intent === 'image'
    || chat?.intent === 'audio'
  ) {
    return { domain: 'media', isPlayableAd: false };
  }
  if (
    chat?.intent === 'coding'
    || toolNames.some(name => name.includes('edit') || name.includes('write') || name.includes('bash') || name.includes('command'))
  ) {
    return { domain: 'coding', isPlayableAd: false };
  }
  if (CLOUD_MENTION_RE.test(allText) && /\b(?:game|player|score)\b|游戏|玩家|得分/i.test(allText)) {
    return { domain: 'game', isPlayableAd: false };
  }
  return { domain: 'general', isPlayableAd: false };
}

export function extractWorkflowContext(params: {
  chat: SuperAgentChat | null;
  activeArtifacts?: SuperAgentArtifact[];
  gameBackend?: GameBackendSummary | null;
  publishState?: WorkflowPublishState | null;
  hasPublished?: boolean;
  locale?: string;
}): WorkflowContext {
  const {
    chat,
    activeArtifacts = [],
    gameBackend = null,
    publishState = null,
    hasPublished = false,
    locale = 'en',
  } = params;

  const mergedArtifacts = new Map<string, SuperAgentArtifact>();
  for (const art of chat?.artifacts ?? []) mergedArtifacts.set(art.id, art);
  for (const art of activeArtifacts) mergedArtifacts.set(art.id, art);
  const artifacts = [...mergedArtifacts.values()];

  const messages = chat?.messages ?? [];
  const userMessages = messages.filter(m => m.role === 'user');
  const lastUser = userMessages.at(-1);
  const recentUserTexts = userMessages.slice(-2).map(messageText).filter(Boolean);
  const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant');
  const lastUserText = lastUser ? messageText(lastUser) : '';
  const lastAssistantText = lastAssistant ? messageText(lastAssistant) : '';
  const recentTurnText = `${lastUserText}\n${lastAssistantText}`.trim();
  const allConversationText = messages
    .filter(m => m.role === 'user' || m.role === 'assistant')
    .map(messageText)
    .join('\n');

  const recentToolEvents = messages
    .slice(-16)
    .map(m => m.toolEvent)
    .filter((ev): ev is NonNullable<SuperAgentMessage['toolEvent']> => Boolean(ev));
  const recentToolNames = recentToolEvents.map(ev => ev.tool.toLowerCase());

  const hasFailedTool = recentToolEvents.some(ev => ev.status === 'failed' || ev.validationPassed === false);
  const hasFileChanges = recentToolEvents.some(ev => Boolean(ev.fileOp) || (ev.files?.length ?? 0) > 0);
  const isCancelled = chat?.state === 'cancelled';
  const hasErrorState = Boolean(
    hasFailedTool
    || chat?.state === 'failed'
    || isCancelled
    || Boolean(chat?.error),
  );

  const { domain, isPlayableAd } = resolveWorkflowDomain(chat, artifacts, recentToolNames, allConversationText);
  const activeGame = [...artifacts].reverse().find(a => a.kind === 'game-project');
  const primaryProject = activeGame
    ?? [...artifacts].reverse().find(a => a.kind === 'design-project' || a.kind === 'motion-project');
  const projectTitle = primaryProject?.title || (chat?.title && chat.title !== 'New conversation' ? chat.title : '');

  const hasTrailer = artifacts.some(a => a.kind === 'motion-project' || a.kind === 'motion-export');
  const hasPitchDeck = artifacts.some(a => a.kind === 'design-project' && /slide|deck|ppt|演示/i.test(`${a.title} ${a.subtitle ?? ''}`));
  const hasShowcasePage = artifacts.some(a => a.kind === 'design-project' && !/slide|deck|ppt|演示/i.test(`${a.title} ${a.subtitle ?? ''}`));
  const resolvedPublished = Boolean(
    hasPublished
    || publishState?.statusTone === 'done'
    || (publishState?.publishedPlatforms?.length ?? 0) > 0
    || Boolean(publishState?.linkUrl),
  );

  return {
    domain,
    locale,
    projectTitle,
    turnCount: userMessages.length,
    lastUserText,
    recentUserTexts,
    lastAssistantText,
    recentTurnText,
    allConversationText,
    recentToolNames,
    hasErrorState,
    isCancelled,
    isPlayableAd,
    hasFileChanges,
    artifacts,
    gameBackend,
    publishState,
    targetPlatformLabel: detectPlatformLabel(allConversationText, publishState, locale),
    architecture: detectArchitecture(gameBackend, allConversationText),
    hasPublished: resolvedPublished,
    hasTrailer,
    hasPitchDeck,
    hasShowcasePage,
  };
}

/**
 * Extracts turn-specific one-click suggestions directly from the latest assistant turn
 * and live publishing state so recommendations adapt dynamically on every single turn.
 */
function extractTurnDirectSuggestions(
  ctx: WorkflowContext,
  t: (key: string) => string,
): NextStepSuggestion[] {
  const direct: NextStepSuggestion[] = [];
  const text = ctx.lastAssistantText.trim();
  const zh = isZh(ctx.locale);

  // 1. Explicit reply prompt (e.g. 回复「已注册」 / reply "Done")
  const zhReplyMatch = text.match(/(?:回复|发送|输入)\s*[「『“"]([^」』”"\n]{1,18})[」』”"]/);
  const enReplyMatch = !zhReplyMatch
    ? text.match(/(?:reply|respond|type|say)\s+["'`]([^"'`\n]{1,22})["'`]/i)
    : null;
  const replyPhrase = (zhReplyMatch?.[1] ?? enReplyMatch?.[1])?.trim();
  if (replyPhrase) {
    direct.push({
      id: `next-step:turn_explicit_reply:${replyPhrase}`,
      nodeId: 'turn_explicit_reply',
      label: zh ? `回复「${replyPhrase}」` : `Reply "${replyPhrase}"`,
      query: zh
        ? `${replyPhrase}，请继续带我完成下一步。`
        : `${replyPhrase} — please guide me through the next step.`,
      icon: 'check-line',
      primary: true,
      tone: 'accent',
      stageReason: 'turn_explicit_reply',
    });
  }

  // 2. Active multi-step platform publishing (e.g. WeChat Step 1/8, Douyin Step 2/5)
  const inPublishWizard = Boolean(
    ctx.publishState?.platformId
    && ctx.publishState.view === 'step'
    && ctx.publishState.statusTone !== 'done',
  );
  if (inPublishWizard) {
    const stepNo = (ctx.publishState?.stepIndex ?? 0) + 1;
    if (!replyPhrase) {
      direct.push({
        id: `next-step:turn_publish_continue:${stepNo}`,
        nodeId: 'turn_publish_continue',
        label: t('Continue publishing step'),
        query: zh
          ? `第 ${stepNo} 步我已完成，请带我继续完成接下来的发布步骤。`
          : `I finished step ${stepNo} — please take me to the next publishing step.`,
        icon: 'upload-2-line',
        primary: true,
        tone: 'accent',
        stageReason: 'turn_publish_step',
      });
    }
    direct.push({
      id: `next-step:turn_publish_help:${stepNo}`,
      nodeId: 'turn_publish_help',
      label: t('Need help with this step'),
      query: zh
        ? `发布第 ${stepNo} 步我遇到一点卡点，请用通俗的话告诉我具体点哪里、怎么填。`
        : `I am stuck on publishing step ${stepNo} — please walk me through exactly where to click and what to enter.`,
      icon: 'error-warning-line',
      tone: 'neutral',
      stageReason: 'turn_publish_help',
    });
  }

  // 3. Explicit concrete offer in the assistant's closing sentence (e.g. "I can tweak X or add Y")
  if (direct.length < 2 && text.length > 0 && !ctx.hasErrorState) {
    const enOffer = text.match(/\b(?:i can|we can|would you like me to|want me to)\s+([^.?!\n]{8,58}?)\s+or\s+([^.?!\n]{8,58}?)[.?!]?\s*$/i);
    const zhOffer = !enOffer
      ? text.match(/(?:我可以|要不要|接下来可以帮你|想让我)\s*([^。？！\n，,]{4,24}?)(?:，|、|或者|还是)\s*([^。？！\n，,]{4,24}?)[。？！]?\s*$/)
      : null;
    const rawOfferA = (enOffer?.[1] ?? zhOffer?.[1])?.trim();
    const rawOfferB = (enOffer?.[2] ?? zhOffer?.[2])?.trim();

    const cleanShortLabel = (phrase: string) => {
      const cleaned = phrase.replace(/^(?:to|also|further|继续|再|帮你)\s*/i, '').trim();
      const capitalized = /^[a-z]/.test(cleaned) ? cleaned[0].toUpperCase() + cleaned.slice(1) : cleaned;
      return capitalized.length > 32 ? `${capitalized.slice(0, 31)}…` : capitalized;
    };

    if (rawOfferA && !/\b(?:rls|cli|mcp|api|supabase)\b/i.test(rawOfferA)) {
      direct.push({
        id: `next-step:turn_offer_a:${ctx.turnCount}`,
        nodeId: 'turn_assistant_offer',
        label: cleanShortLabel(rawOfferA),
        query: zh
          ? `好，帮我${rawOfferA}。`
          : `Yes, please ${rawOfferA} for${nameSuffixEn(ctx)}.`,
        icon: 'sparkling-line',
        primary: direct.length === 0,
        tone: 'accent',
        stageReason: 'turn_assistant_offer',
      });
    }
    if (rawOfferB && direct.length < 2 && !/\b(?:rls|cli|mcp|api|supabase)\b/i.test(rawOfferB)) {
      direct.push({
        id: `next-step:turn_offer_b:${ctx.turnCount}`,
        nodeId: 'turn_assistant_offer',
        label: cleanShortLabel(rawOfferB),
        query: zh
          ? `好，帮我${rawOfferB}。`
          : `Yes, please ${rawOfferB} for${nameSuffixEn(ctx)}.`,
        icon: 'sparkling-line',
        tone: 'neutral',
        stageReason: 'turn_assistant_offer',
      });
    }
  }

  return direct;
}

function findActionableUpstreamAncestor(
  nodeId: WorkflowNodeId,
  completedNodes: Set<WorkflowNodeId>,
  visited = new Set<WorkflowNodeId>(),
): WorkflowNodeId | null {
  if (visited.has(nodeId)) return null;
  visited.add(nodeId);
  const node = WORKFLOW_GRAPH[nodeId];
  if (!node) return null;

  const missingReqs = node.requires.filter(req => !completedNodes.has(req));
  if (missingReqs.length === 0) {
    return completedNodes.has(nodeId) ? null : nodeId;
  }

  for (const reqId of missingReqs) {
    const ancestor = findActionableUpstreamAncestor(reqId, completedNodes, visited);
    if (ancestor) return ancestor;
  }
  return null;
}

const DYNAMIC_TURN_NODES = new Set<WorkflowNodeId>([
  'turn_explicit_reply',
  'turn_publish_continue',
  'turn_publish_help',
  'turn_assistant_offer',
]);

export function resolveNextStepWorkflow(
  ctx: WorkflowContext,
  options: {
    t: (key: string) => string;
    locale?: string;
    maxItems?: number;
  },
): NextStepSuggestion[] {
  const { t, maxItems = 5 } = options;
  const directSuggestions = extractTurnDirectSuggestions(ctx, t);

  const domainNodes = Object.values(WORKFLOW_GRAPH).filter(
    node => node.domain === ctx.domain && !DYNAMIC_TURN_NODES.has(node.id),
  );
  const completedNodes = new Set<WorkflowNodeId>();
  const mentionedNodes = new Set<WorkflowNodeId>();

  for (const node of domainNodes) {
    if (node.detectCompleted(ctx)) {
      completedNodes.add(node.id);
    }
    if (node.detectMentioned?.(ctx)) {
      mentionedNodes.add(node.id);
    }
  }

  const lastUserJoined = ctx.recentUserTexts.join('\n');
  const candidateScores = new Map<WorkflowNodeId, { score: number; reason: string }>();
  const addScore = (nodeId: WorkflowNodeId, delta: number, reason: string) => {
    const node = WORKFLOW_GRAPH[nodeId];
    if (!node || node.domain !== ctx.domain || DYNAMIC_TURN_NODES.has(nodeId)) return;
    if (!node.requires.every(req => completedNodes.has(req))) return;
    if (completedNodes.has(nodeId) && !node.repeatable) return;

    const prev = candidateScores.get(nodeId);
    const dynamic = node.dynamicBoost?.(ctx) ?? 0;
    // Anti-repetition cooldown: demote actions the user literally just asked for in the previous turn.
    const cooldown = !prev && node.cooldownPattern && lastUserJoined && node.cooldownPattern.test(lastUserJoined)
      ? -24
      : 0;
    const base = prev ? prev.score : 10 + node.stage * 2 + dynamic + cooldown;
    const nextScore = base + delta;
    const keepPrevReason = Boolean(
      prev && (
        prev.reason === 'error_recovery'
        || prev.reason === 'upstream_prerequisite'
        || prev.score >= nextScore
      ),
    );
    candidateScores.set(nodeId, {
      score: nextScore,
      reason: keepPrevReason ? prev!.reason : reason,
    });
  };

  // 1. Upstream prerequisite promotion from downstream mentions
  for (const mentionedId of mentionedNodes) {
    const node = WORKFLOW_GRAPH[mentionedId];
    if (!node) continue;
    const unmet = node.requires.filter(req => !completedNodes.has(req));
    if (unmet.length > 0) {
      const upstream = findActionableUpstreamAncestor(mentionedId, completedNodes);
      if (upstream) {
        addScore(upstream, 55, 'upstream_prerequisite');
      }
    } else if (!completedNodes.has(mentionedId) || node.repeatable) {
      addScore(mentionedId, 28, 'context_mentioned');
    }
  }

  // 2. Reactive recovery on failed/cancelled turns
  if (ctx.hasErrorState) {
    if (ctx.domain === 'game') {
      addScore('game_fix_errors', 90, 'error_recovery');
    } else if (ctx.domain === 'general') {
      addScore('general_recover_error', 90, 'error_recovery');
    }
  }

  // 3. Downstream edge traversal from completed milestones
  const highestStage = [...completedNodes].reduce(
    (max, id) => Math.max(max, WORKFLOW_GRAPH[id]?.stage ?? 0),
    0,
  );
  for (const doneId of completedNodes) {
    const doneNode = WORKFLOW_GRAPH[doneId];
    if (!doneNode) continue;
    const frontierBonus = doneNode.stage === highestStage ? 18 : 6;
    for (const targetId of doneNode.next) {
      const targetNode = WORKFLOW_GRAPH[targetId];
      if (!targetNode) continue;
      const softBonus = targetNode.softRequires?.some(sr => completedNodes.has(sr)) ? 8 : 0;
      const primaryBias = targetNode.tone === 'accent' ? 4 : 0;
      addScore(targetId, frontierBonus + softBonus + primaryBias, `from:${doneId}`);
    }
  }

  // 4. Fallback root entry when nothing completed yet in domain
  if (candidateScores.size === 0) {
    for (const node of domainNodes) {
      if (node.requires.length === 0 && !completedNodes.has(node.id)) {
        addScore(node.id, 15, 'domain_entry');
      }
    }
  }

  const remainingSlots = Math.max(0, maxItems - directSuggestions.length);
  const ranked = [...candidateScores.entries()]
    .filter(([, meta]) => meta.score > 0)
    .sort((a, b) => {
      if (b[1].score !== a[1].score) return b[1].score - a[1].score;
      return WORKFLOW_GRAPH[a[0]].stage - WORKFLOW_GRAPH[b[0]].stage;
    })
    .slice(0, remainingSlots);

  const graphSuggestions: NextStepSuggestion[] = ranked.map(([nodeId, meta], index) => {
    const node = WORKFLOW_GRAPH[nodeId];
    const isPrimary = directSuggestions.length === 0 && index === 0;
    return {
      id: `next-step:${node.id}`,
      nodeId: node.id,
      label: t(node.label),
      query: node.buildQuery(ctx),
      icon: node.icon,
      primary: isPrimary,
      tone: isPrimary ? (node.tone ?? 'accent') : (node.tone ?? 'neutral'),
      stageReason: meta.reason,
    };
  });

  // Ensure error recovery always stays at index 0 when the turn actually failed.
  if (ctx.hasErrorState && graphSuggestions[0]?.tone === 'warn') {
    const [warnItem, ...restGraph] = graphSuggestions;
    const demotedDirect = directSuggestions.map(item => ({ ...item, primary: false }));
    return [{ ...warnItem, primary: true }, ...demotedDirect, ...restGraph].slice(0, maxItems);
  }

  const combined = [...directSuggestions, ...graphSuggestions].slice(0, maxItems);
  return combined.map((item, idx) => ({
    ...item,
    primary: idx === 0,
  }));
}
