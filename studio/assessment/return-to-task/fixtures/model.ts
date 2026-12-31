/** Pure assessment model. Monetary debits are integer cents. No billing or AI network calls. */
export const tiers = ['Go', 'Go Plus', 'Go Pro', 'Go Max', 'Go Ultra'] as const;
export const prices = [10, 20, 100, 200, 300, 450, 600];
export const annual = [84, 168, 720, 1200, 2400, 3600, 4800];
export const gifts = [0, 20, 120, 300, 700, 1200, 2000];
const months = [0, 0, 7, 7, 14, 30, 30];
const years = [0, 0, 14, 30, 90, 180, 365];
const renewals = [10, 20, 100, 200, 500, 750, 1000];
export const sceneList = [
  'first',
  'unlock',
  'once',
  'text',
  'trial',
  'member',
  'wallet',
  'often',
  'annual',
  'expiry',
  'ultra',
  'browse',
] as const;
export type Scene = (typeof sceneList)[number];
export type Pattern = 'inline' | 'dialog' | 'auto' | 'away';
export type Phase =
  | 'before'
  | 'payment'
  | 'sync'
  | 'pending'
  | 'unknown'
  | 'mismatch'
  | 'ready'
  | 'working'
  | 'result'
  | 'failed'
  | 'deferred'
  | 'updated';
export type Stage = 'pre' | 'pay' | 'return' | 'post';
export type Kind = 'subscribe' | 'topup' | 'refresh' | 'owner' | 'use' | 'trial';
export type Feature = {
  label: string;
  who: string;
  where: string;
  signal: string;
  propose: string;
  level: string;
  started: number;
  target: number;
  credit: number;
  title: string;
  reason: string;
  quiet: string;
  measure: string;
};
export const scenes: Record<Scene, Feature> = {
  first: {
    label: '首次生图',
    who: '免费版',
    where: '模型选择器',
    signal: '选中受限模型',
    propose: '首购 Go Plus',
    level: '首购',
    started: -1,
    target: 1,
    credit: 0,
    title: '做这张图，最低买哪档？',
    reason: '选模型时只标可用档位。点击生成后，再解释为什么需要 Plus，给出首月和续费价格。',
    quiet: '首次打开、输入中不弹窗。有适用试用时，先让用户试。',
    measure: '首购后成功生成原图的比例',
  },
  unlock: {
    label: '文字转生图',
    who: 'Go',
    where: '图片输入框',
    signal: '从文案转到做封面',
    propose: '补差升到 Plus',
    level: '升档',
    started: 0,
    target: 1,
    credit: 5,
    title: '已经买了 Go，还要补多少？',
    reason: '他已经付过一次。把原订阅抵扣和本次补差放在一起，明确新增的是生图能力。',
    quiet: '继续写文案时不推升档。抵扣未知时只提供查价。',
    measure: '看差价后完成升档并生图的比例',
  },
  once: {
    label: '临时用完',
    who: 'Go Plus',
    where: '生成按钮',
    signal: '赠送和钱包都用完',
    propose: '等刷新或单次充',
    level: '补量',
    started: 1,
    target: 1,
    credit: 2,
    title: '只差这一次，能等也能补',
    reason: '模型已经能用。把恢复时间和充值放在同一处，能等的人可以留住草稿。',
    quiet: '订阅额度、限期无限用或钱包仍能覆盖时，不推充值。',
    measure: '充值或恢复后完成原任务的比例',
  },
  text: {
    label: '只写策划',
    who: '免费版',
    where: '文字输入框',
    signal: '试用已用完',
    propose: '首购 Go',
    level: '首购',
    started: -1,
    target: 0,
    credit: 0,
    title: '只想写字，Go 就够了',
    reason: '按这条指令需要的文字模型推荐。展示首月价与续费价，保留单次充值入口。',
    quiet: '不拿生图和视频权益打断文字任务。',
    measure: '首次订阅后原稿完成率',
  },
  trial: {
    label: '还有试用',
    who: '免费版',
    where: '模型列表',
    signal: '有适用的 Lite 试用',
    propose: '先试一张',
    level: '试用',
    started: -1,
    target: 1,
    credit: 0,
    title: '有适用试用，就先试一张',
    reason: '仅在账户确有试用且当前参数适配时提供 Lite。用户主动切换后才发起请求。',
    quiet: '不擅自改模型。试用不适用时，回到原模型的权限说明。',
    measure: '试用出图率与后续主动订阅率',
  },
  member: {
    label: '团队成员',
    who: '非所有者',
    where: '团队工作空间',
    signal: '没有购买权',
    propose: '复制升级需求',
    level: '协作',
    started: 0,
    target: 1,
    credit: 0,
    title: '把需求交给能付费的人',
    reason: '成员只需要一段能转给所有者的需求。空间、模型、所需档位已带上，提示词和图片留在本地。',
    quiet: '隐藏购买、充值和营销入口。申请不会自动发送。',
    measure: '所有者处理后原成员的任务完成率',
  },
  wallet: {
    label: '将扣钱包',
    who: 'Go Plus',
    where: '生成按钮',
    signal: '赠送不足，钱包有钱',
    propose: '先说明从哪扣',
    level: '扣费',
    started: 1,
    target: 1,
    credit: 0,
    title: '第一次动用钱包，先说清楚',
    reason: '剩余赠送能抵一部分。提交前拆开两笔钱，出图后对照实际扣费。',
    quiet: '钱包够用时不拦去充值。使用余额与自动充值是两件事。',
    measure: '钱包首次扣费后的申诉率',
  },
  often: {
    label: '持续超额',
    who: 'Go Plus',
    where: '用量明细',
    signal: '近两期都额外付费',
    propose: '算清再升 Pro',
    level: '升档',
    started: 1,
    target: 2,
    credit: 10,
    title: '连续两期超额，再比较升档',
    reason: '从实际消耗算成本，充值金额不能代表用量。只有同样任务换档更省，才建议升档。',
    quiet: '一次冲刺、模型不可抵扣或历史不足时，保留充值和等待。',
    measure: '升档后次周期留存与实际支出',
  },
  annual: {
    label: '稳定月付',
    who: 'Go Plus',
    where: '作品交付后',
    signal: '连续使用且本档够用',
    propose: '同档转年付',
    level: '续订',
    started: 1,
    target: 1,
    credit: 10,
    title: '先交付作品，再谈年付',
    reason: '连续三个月都有交付、原档已够用。一次付清和省多少并列，作品始终可以下载。',
    quiet: '首单、已年付、刚拒绝或近期异常时不提示。建议间隔 7 天，关闭后 14 天。',
    measure: '转年付率与作品下载完成率',
  },
  expiry: {
    label: '限免结束',
    who: 'Go Pro',
    where: '下次使用前',
    signal: '指定模型限免结束',
    propose: '标清已转按量',
    level: '扣费',
    started: 2,
    target: 2,
    credit: 0,
    title: '限免结束，先解释下一次',
    reason: '同一个模型昨天无限用，今天按量计费。第一次恢复扣费前，在原模型旁标出来源和估算。',
    quiet: '会员赠送够用就继续。活动到期不等于套餐到期。',
    measure: '规则变更后首次使用的扣费疑问率',
  },
  ultra: {
    label: '最高档用完',
    who: 'Go Ultra',
    where: '生成按钮',
    signal: '适用额度已用完',
    propose: '单次充值',
    level: '补量',
    started: 4,
    target: 4,
    credit: 0,
    title: '最高档也可能只差这一次',
    reason: '先确认本次已超出无限用范围。当前档位保留，只给恢复时间和补余额的入口。',
    quiet: '没有更高档就不显示升档入口。',
    measure: '补量后完成率与误导反馈',
  },
  browse: {
    label: '主动看价',
    who: '免费版',
    where: '顶部定价',
    signal: '还没有待办任务',
    propose: '五档自由比较',
    level: '自选',
    started: -1,
    target: 1,
    credit: 0,
    title: '没有明确任务，就让他自选',
    reason: '主动点开定价的人没有受阻操作。五档同时可比，购买后展示可用入口。',
    quiet: '不虚构“未完成任务”，不自动生成。',
    measure: '主动选购后首次创作率',
  },
};
export const patterns: Record<
  Pattern,
  { title: string; match: string; heading: string; reason: string; quiet: string; measure: string }
> = {
  inline: {
    title: '原位解锁',
    match: '还在原任务',
    heading: '让原来的「生成」亮起来',
    reason: '解锁的是刚才选的模型。把生效提示贴在输入框旁，收起提示也能看到可用状态。',
    quiet: '默认只恢复草稿。确认生成后才消耗额度。',
    measure: '用户从返回到再次提交的时间',
  },
  dialog: {
    title: '任务确认窗',
    match: '离开较久，需核对原稿',
    heading: '隔了很久，先认回原稿',
    reason: '把缩略图、模型和费用来源放进同一扇小窗。可以接着做，也能退回修改。',
    quiet: '仅在需要重新核对任务时使用，同一笔订单只出现一次。',
    measure: '确认后开工率与撤回率',
  },
  auto: {
    title: '授权后自动生成',
    match: '已明确同意自动生成',
    heading: '已确认的那一次，直接做完',
    reason: '用户在付款前主动勾选。核对原稿、工作空间和费用来源后，只执行一次。',
    quiet: '默认不勾选。内容变了、需扣钱包或已提交时不自动执行。',
    measure: '免二次点击完成率与重复提交率',
  },
  away: {
    title: '跨页找回',
    match: '已切到别处',
    heading: '换了页面，给一条回去的路',
    reason: '换了页面就留在当前页。右下角提醒能直达原稿，关掉后仍可从任务列表找回。',
    quiet: '只在同一工作空间提示，不覆盖正在编辑的新内容。',
    measure: '跨页找回率与草稿冲突率',
  },
};
export const patternList = Object.keys(patterns) as Pattern[];
export const isScene = (id: string | null): id is Scene => !!id && sceneList.includes(id as Scene);
export const canPay = (id: Scene) => !['member', 'wallet', 'expiry'].includes(id);
export const canTopup = (id: Scene) => ['once', 'often', 'ultra', 'text'].includes(id);
export const canAuto = (id: Scene) => ['first', 'unlock', 'often'].includes(id);
export const canPattern = (id: Scene) => !['annual', 'browse'].includes(id);
export const formatMoney = (usd: number) => '$' + usd.toLocaleString('en-US', { maximumFractionDigits: 2 });
export const fmtCents = (cents: number) => '$' + (cents / 100).toFixed(Number.isInteger(cents) ? 2 : 3);
export const planName = (tier: number) => tiers[tier] ?? '免费版';
export const spaceName = (id: Scene) => (id === 'member' ? '海岛创意组' : '我的工作空间');
export const modelNames = ['Nano Banana 3', 'GPT Image 2.0', 'Nano Banana 3 Lite', 'DeepSeek V4.1 Flash Eco', 'Seedream 5.5'] as const;
export const seedream = 4;
export const imageSize = (model: number) => (model === seedream ? '2K' : '1K');
export const imagePrompt = '把竖屏分镜延展成横版封面。纸船和灯塔放在右侧，保留清晨的暖光，左侧给片名留白。';
export const textPrompt = '为《潮汐来信》写一段开场白，讲一封信如何乘着潮水去找灯塔。';
export type Draft = { prompt: string; model: number; ratio: string; count: number; ref: boolean };
export function draftFor(id: Scene): Draft {
  return {
    prompt:
      id === 'text'
        ? textPrompt
        : id === 'trial'
          ? '为《潮汐来信》画一张清晨的封面。红白纸船漂在浅蓝色的海面上，远处有一座灯塔。'
          : imagePrompt,
    model: id === 'text' ? 3 : id === 'first' || id === 'unlock' ? seedream : 0,
    ratio: '16:9',
    count: 1,
    ref: !['text', 'trial', 'browse'].includes(id),
  };
}
export interface Purchase {
  kind: Kind;
  tier: number;
  variant: number;
  year: boolean;
  due: number;
  renewal: number;
  credit: number;
  deposit: number;
  gift: number;
  days: number;
  auto: boolean;
}
export function planOrder(
  id: Scene,
  tier = scenes[id].target,
  year = id === 'annual',
  variant = 0,
  auto = false,
): Purchase {
  const sc = scenes[id],
    i = tier === 4 ? 4 + variant : tier;
  const price = year ? annual[i] : sc.started < 0 && i < 4 ? prices[i] * 0.8 : prices[i];
  return {
    kind: 'subscribe',
    tier,
    variant: tier === 4 ? variant : 0,
    year,
    due: price - sc.credit,
    renewal: renewals[i] * (year ? 12 : 1),
    credit: sc.credit,
    deposit: 0,
    gift: gifts[i],
    days: (year ? years : months)[i],
    auto,
  };
}
export const walletAmounts = [10, 20, 50, 100, 200, 500, 1000, 3000];
export function existing(id: Scene, kind: Kind = 'use', amount = 0): Purchase {
  const sc = scenes[id],
    tier = kind === 'owner' ? 1 : sc.started;
  const gift =
    kind === 'owner'
      ? 20
      : kind === 'refresh'
        ? gifts[tier]
        : id === 'wallet'
          ? 0.04
          : id === 'expiry'
            ? 46.8
            : id === 'annual'
              ? 12
              : 0;
  const bonus = ({ 200: 20, 500: 75, 1000: 200, 3000: 750 } as Record<number, number>)[amount] ?? 0;
  return {
    kind,
    tier,
    variant: 0,
    year: false,
    due: amount,
    renewal: 0,
    credit: 0,
    deposit: amount + bonus,
    gift: gift ?? 0,
    days: 0,
    auto: false,
  };
}
export function sampleOrder(id: Scene, pattern: Pattern = 'inline'): Purchase {
  if (id === 'member') return existing(id, 'owner');
  if (id === 'wallet' || id === 'expiry') return existing(id);
  if (id === 'trial') return existing(id, 'trial');
  if (id === 'once' || id === 'ultra') return existing(id, 'topup', 10);
  return planOrder(id, scenes[id].target, id === 'annual', 0, pattern === 'auto' && canAuto(id));
}
/** Reject incoherent messages received from the isolated local checkout. */
export function acceptOrder(id: Scene, raw: unknown, draft: Draft, pattern: Pattern = 'inline'): Purchase | null {
  if (!raw || typeof raw !== 'object' || !canPay(id)) return null;
  const { kind, tier, variant, year, amount, auto } = raw as Record<string, unknown>;
  if (kind === 'topup' && canTopup(id) && typeof amount === 'number' && walletAmounts.includes(amount))
    return existing(id, 'topup', amount);
  if (
    kind !== 'subscribe' ||
    typeof tier !== 'number' ||
    !Number.isInteger(tier) ||
    tier < 0 ||
    tier > 4 ||
    typeof year !== 'boolean' ||
    typeof variant !== 'number' ||
    ![0, 1, 2].includes(variant)
  )
    return null;
  if (id === 'ultra' || (tier === 0 && !['browse', 'text'].includes(id))) return null;
  const current = scenes[id].started;
  if (tier < current || (tier === current && !year)) return null;
  return planOrder(id, tier, year, variant, auto === true && current !== tier && canOfferAuto(id, draft, pattern));
}
export type Cost = {
  giftBefore: number;
  walletBefore: number;
  gift: number;
  wallet: number;
  total: number;
  source: string;
  free: boolean;
  supported: boolean;
  blocked: boolean;
};
export function quote(id: Scene, d: Draft, order: Purchase | null): Cost {
  const o = order ?? existing(id),
    trial = o.kind === 'trial' && d.model === 2;
  const included = (d.model === 0 || d.model === 3) && o.days > 0;
  const writing = d.model === 3 && o.tier >= 0;
  const supported = d.model === 3 ? writing || o.kind === 'topup' : trial || o.tier >= 1;
  const gpt = ({ 2: 18, 3: 16, 4: 15 } as Record<number, number>)[o.tier] ?? 20;
  const total = trial || included || writing ? 0 : [12, gpt, 0, 2, d.ref ? 4.3 : 3.5][d.model] * d.count;
  const giftBefore = Math.round(o.gift * 100);
  const walletBefore = 100 * o.deposit + (id === 'wallet' ? 680 : 0);
  const gift = Math.min(total, giftBefore),
    wallet = total - gift;
  const source = trial
    ? '试用额度'
    : included
      ? '限期无限用'
      : writing
        ? 'Coding Plan 共享额度'
        : wallet > 0
          ? gift > 0
            ? '赠送额度 + API 钱包'
            : 'API 钱包'
          : '会员赠送额度';
  return {
    total,
    giftBefore,
    walletBefore,
    gift,
    wallet,
    source,
    free: trial || included || writing,
    supported,
    blocked: !supported || wallet > walletBefore,
  };
}
export function activated(id: Scene, d: Draft, o: Purchase) {
  const p = planName(o.tier),
    model = modelNames[d.model];
  if (o.kind === 'refresh') return ['额度已恢复', fmtCents(o.gift * 100) + ' 赠送额度可用'];
  if (o.kind === 'owner') return ['团队已开通 Go Plus', model + ' 已解锁'];
  if (o.kind === 'trial') return ['已选 Lite 试用', '仅生成 1 张，不扣钱包'];
  if (o.kind === 'topup') return ['API 钱包已到账 ' + formatMoney(o.deposit), planName(o.tier) + ' 保持不变'];
  if (o.kind === 'use')
    return id === 'expiry' ? ['限免已结束', '本次使用会员赠送额度'] : ['钱包余额可用', '仅扣除赠送额度未覆盖的部分'];
  if (o.tier === scenes[id].started) return [p + ' 已转为年付', '额度已按新周期发放'];
  if (id === 'annual') return [p + ' 已生效', '已交付的作品仍可下载'];
  if (id === 'browse') return [p + ' 已生效', o.tier === 0 ? '可以开始写策划了' : '可以开始创作了'];
  return [p + ' 已生效', d.model === 3 ? '可以继续写策划了' : model + ' 已解锁'];
}
export interface Job {
  scene: Scene;
  phase: Phase;
  pattern: Pattern;
  draft: Draft;
  snapshot: Draft | null;
  order: Purchase | null;
  payWallet: boolean;
  hidden: boolean;
  cancelled: boolean;
  seq: number;
  done: number;
  failOnce: boolean;
  startedAt: number;
  account: string;
  take: number;
  nextDraft: string;
}
export function start(id: Scene, prompt?: string): Job {
  const d = draftFor(id);
  if (prompt) d.prompt = prompt;
  return {
    scene: id,
    phase: 'before',
    pattern: 'inline',
    draft: d,
    snapshot: null,
    order: null,
    payWallet: false,
    hidden: false,
    cancelled: false,
    seq: 0,
    done: 0,
    failOnce: false,
    startedAt: 0,
    account: spaceName(id),
    take: 0,
    nextDraft: '',
  };
}
export const stageOf = (p: Phase): Stage =>
  p === 'before' || p === 'deferred'
    ? 'pre'
    : p === 'payment'
      ? 'pay'
      : p === 'result' || p === 'failed' || p === 'working'
        ? 'post'
        : 'return';
export const same = (a: Draft | null, b: Draft) =>
  !!a && a.prompt === b.prompt && a.count === b.count && a.model === b.model && a.ratio === b.ratio && a.ref === b.ref;
export function canOfferAuto(scene: Scene, draft: Draft, pattern: Pattern) {
  return pattern !== 'away' && canAuto(scene) && draft.count === 1 && Boolean(draft.prompt.trim());
}
export function authorize(j: Job) {
  const { scene, draft, order, snapshot } = j;
  const cost = quote(scene, draft, order);
  return (
    canOfferAuto(scene, draft, j.pattern) &&
    order?.kind === 'subscribe' &&
    order.auto &&
    same(snapshot, draft) &&
    !cost.blocked &&
    !cost.wallet &&
    j.seq === 0 &&
    j.account === spaceName(scene)
  );
}
export function submit(j: Job, now = Date.now()): Job {
  if (
    !['ready', 'failed'].includes(j.phase) ||
    !j.draft.prompt.trim() ||
    !j.order ||
    j.account !== spaceName(j.scene) ||
    j.done ||
    quote(j.scene, j.draft, j.order).blocked
  )
    return j;
  return { ...j, phase: 'working', seq: j.seq + 1, snapshot: { ...j.draft }, startedAt: now, hidden: true };
}
export function finish(j: Job): Job {
  if (j.phase !== 'working') return j;
  return { ...j, phase: j.failOnce ? 'failed' : 'result', done: j.failOnce ? 0 : 1, failOnce: false };
}
export function confirm(j: Job): Job {
  if (!['sync', 'pending', 'mismatch', 'unknown'].includes(j.phase) || !j.order || j.account !== spaceName(j.scene))
    return j;
  const ready: Job = { ...j, phase: 'ready', hidden: false };
  if (j.scene === 'annual' || j.scene === 'browse') return { ...ready, pattern: 'inline' };
  if (j.order.auto && j.snapshot && !same(j.snapshot, j.draft))
    return { ...ready, phase: 'updated', pattern: 'inline' };
  return authorize(ready)
    ? submit({ ...ready, pattern: 'auto' })
    : { ...ready, pattern: ready.pattern === 'auto' ? 'inline' : ready.pattern };
}
export function preview(id: Scene, stage: Stage, pattern: Pattern = 'inline', original?: Draft): Job {
  const base = start(id);
  if (original) base.draft = { ...original };
  const order = sampleOrder(id, pattern);
  if (stage === 'pre') return base;
  if (stage === 'pay' && canPay(id))
    return { ...base, phase: 'payment', payWallet: ['once', 'ultra'].includes(id), snapshot: { ...base.draft } };
  if (order.kind === 'trial') base.draft = { ...base.draft, model: 2, count: 1, ref: false };
  const ready: Job = {
    ...base,
    order,
    snapshot: { ...base.draft },
    phase: 'ready',
    pattern: canPattern(id) ? pattern : 'inline',
  };
  if (stage === 'post')
    return id === 'annual' || id === 'browse' ? { ...ready, phase: 'result' } : finish(submit(ready));
  return pattern === 'auto' && authorize(ready) ? submit(ready) : ready;
}
export function compareCosts(previous: number, last: number) {
  const avg = (last + previous) / 2,
    costPlus = 20 + avg,
    costPro = 100 + Math.max(0, 20 + avg - 120);
  return {
    avg,
    costPlus,
    costPro,
    saving: Math.round((costPlus - costPro) * 100) / 100,
    recommend: Math.min(previous, last) > 80 && costPlus > costPro,
  };
}
