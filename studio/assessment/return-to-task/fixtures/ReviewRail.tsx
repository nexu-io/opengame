import { useState, type ReactNode } from 'react';
import {
  RiShieldCheckLine,
  RiLayoutGridLine,
  RiArrowRightLine,
  RiRefreshLine,
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiCheckLine,
  RiLayoutRightLine,
  RiCloseLine,
  RiCheckboxCircleFill,
  RiLockUnlockLine,
  RiPlayCircleLine,
  RiPagesLine,
  RiWindowLine,
  RiBankCardLine,
  RiWallet3Line,
  RiLoader4Line,
  RiImageLine,
  RiFileTextLine,
  RiGroupLine,
  RiCalendarCheckLine,
  RiMoneyDollarCircleLine,
  RiTimeLine,
  RiArrowRightUpLine,
  RiFlashlightLine,
  RiFocus3Line,
  RiBarChartGroupedLine,
  RiArrowGoBackLine,
  RiErrorWarningLine,
  RiFileEditLine,
  RiEyeLine,
  RiRouteLine,
  RiInformationLine,
} from 'open-design-ui/icons';
import { B, I, Panel, useJ, plan, balance, Jump, Mini } from './ui';
import {
  type Scene,
  type Stage,
  sceneList,
  scenes,
  patterns,
  patternList,
  canPattern,
  canAuto,
  canOfferAuto,
  canTopup,
  canPay,
  planName,
  quote,
} from './model';

const marks = {
  first: RiImageLine,
  unlock: RiLockUnlockLine,
  once: RiWallet3Line,
  text: RiFileTextLine,
  trial: RiFlashlightLine,
  member: RiGroupLine,
  wallet: RiMoneyDollarCircleLine,
  often: RiBarChartGroupedLine,
  annual: RiCalendarCheckLine,
  expiry: RiTimeLine,
  ultra: RiWallet3Line,
  browse: RiBankCardLine,
};
const steps: { id: Stage; name: string; short: string }[] = [
  { id: 'pre', name: '付费前', short: '付费前' },
  { id: 'pay', name: '选购与付款', short: '选购' },
  { id: 'return', name: '返回时', short: '返回时' },
  { id: 'post', name: '付费后', short: '付费后' },
];
const repeat = (id: Scene) => ['wallet', 'expiry', 'ultra', 'often', 'annual'].includes(id);
const stepName = (id: Stage, scene: Scene, defaultName: string) =>
  id === 'pre' && repeat(scene)
    ? ['wallet', 'expiry'].includes(scene)
      ? '使用前'
      : '再次付费前'
    : id === 'pay' && !canPay(scene)
      ? '处理方式'
      : id === 'post' && ['annual', 'browse'].includes(scene)
        ? '后续使用'
        : defaultName;
const headingKeys = { pre: '触发时机', pay: '选购衔接', return: '生效反馈', post: '首次使用' };
const stepsGraphic = { inline: RiLockUnlockLine, dialog: RiWindowLine, auto: RiPlayCircleLine, away: RiPagesLine };
const links = {
  pre: [
    ['first', '首次生图', '最低可用档'],
    ['unlock', '从文字到图片', '原套餐抵扣'],
    ['once', '临时用完', '只补这一次'],
    ['text', '只写策划', '推荐 Go'],
  ],
  post: [
    ['wallet', '即将扣钱包', '先看扣费来源'],
    ['often', '连续超额', '比较两期支出'],
    ['annual', '稳定月付', '交付后再提年付'],
    ['expiry', '限免结束', '第一次恢复按量'],
  ],
} as const;
function SceneSelect() {
  const { j, pop, toggle, openCase, overlay } = useJ();
  const sc = scenes[j.scene];
  return (
    <div className="j-drop">
      <B act="scene" aria-expanded={pop === 'scene'} className="j-scene" onClick={() => toggle('scene')}>
        <span className="j-who">
          {sc.who}
          <i>·</i>
        </span>
        {sc.label}
        <RiArrowDownSLine size={16} />
      </B>
      {pop === 'scene' && (
        <div className="j-select-list">
          <h4>切换演示场景</h4>
          {sceneList.map((id) => {
            const Icon = marks[id];
            return (
              <B
                key={id}
                act={'scene-' + id}
                className={id === j.scene ? 'is-checked' : ''}
                onClick={() => openCase(id, 'pre')}
              >
                <Icon size={16} />
                <b>{scenes[id].label}</b>
                <span>{scenes[id].who}</span>
                {j.scene === id && <RiCheckLine />}
              </B>
            );
          })}
          <B onClick={() => overlay('exceptions')}>
            <RiErrorWarningLine />
            <b>异常与恢复</b>
            <RiArrowRightSLine />
          </B>
        </div>
      )}
    </div>
  );
}
export function ReviewTop({ children }: { children?: ReactNode }) {
  const { j, stage, notes, compact, sheet, overlay, pickStage, toggleNotes, reset } = useJ();
  return (
    <header className="j-top">
      <div className="j-top-start">
        <B act="map" className="j-all" onClick={() => overlay('flow')}>
          <RiLayoutGridLine size={18} />
          <span>触点地图</span>
        </B>
        <i className="j-rule" />
        <SceneSelect />
      </div>
      <nav aria-label="演示步骤" className="j-steps">
        {steps.map(({ id, name, short }, i) => (
          <div key={id} className="j-step-wrap">
            {i > 0 && <RiArrowRightSLine size={16} />}
            <B
              className={'j-step' + (stage === id ? ' is-active' : '')}
              data-step={id}
              act={'step-' + id}
              onClick={() => pickStage(id)}
              aria-current={stage === id ? 'step' : undefined}
            >
              <span className="j-step-num">0{i + 1}</span>
              <span className="j-long">{stepName(id, j.scene, name)}</span>
              <span className="j-short">
                {id === 'pay' && !canPay(j.scene) ? '处理' : id === 'pre' && repeat(j.scene) ? '使用前' : short}
              </span>
            </B>
          </div>
        ))}
      </nav>
      <div className="j-top-end">
        {children}
        <B className="j-start" act="reset" aria-label="从付费前重新体验" title="从付费前重新体验" onClick={reset}>
          <RiRefreshLine size={16} />
          <span>从头体验</span>
        </B>
        <i className="j-rule" />
        <B
          className="j-notes-switch"
          act="notes"
          aria-pressed={compact ? sheet : notes}
          onClick={toggleNotes}
          title="切换设计思路"
        >
          <RiLayoutRightLine size={17} />
          <span>设计思路</span>
        </B>
      </div>
    </header>
  );
}
function Choices({ children, title, more }: { children: ReactNode; title: string; more?: ReactNode }) {
  return (
    <div className="j-options">
      <h4>
        {title}
        {more}
      </h4>
      {children}
    </div>
  );
}
function CaseRows({ period }: { period: 'pre' | 'post' }) {
  const { j, openCase, overlay } = useJ();
  const options = links[period];
  return (
    <Choices
      title={period === 'post' ? '付费后的下一次触点' : '换个用户，看推荐怎么变'}
      more={
        <B act="all" onClick={() => overlay('flow')}>
          全部
          <RiArrowRightSLine size={14} />
        </B>
      }
    >
      {options.map(([id, label, desc]) => {
        const Mark = marks[id];
        return (
          <B
            key={id}
            className={'j-option' + (j.scene === id && j.phase === 'before' ? ' is-picked' : '')}
            act={'quick-' + id}
            onClick={() => openCase(id, 'pre')}
          >
            <span className="j-choice-icon">
              <Mark size={18} />
            </span>
            <span>
              <b>{label}</b>
              <small>{desc}</small>
            </span>
            {j.scene === id && j.phase === 'before' ? <RiCheckLine size={16} /> : <RiArrowRightSLine size={15} />}
          </B>
        );
      })}
    </Choices>
  );
}
function ReturnRows() {
  const { j, choosePattern, openCase, overlay } = useJ();
  const exceptions = ['pending', 'mismatch', 'unknown', 'updated', 'sync'].includes(j.phase);
  return (
    <Choices
      title="四种返回方式"
      more={
        <B act="logic" onClick={() => overlay('reason')}>
          怎么选
          <RiArrowRightSLine size={14} />
        </B>
      }
    >
      {patternList.map((id) => {
        const p = patterns[id],
          Mark = stepsGraphic[id];
        const fallback =
          !canPattern(j.scene) ||
          (id === 'auto' && (!canAuto(j.scene) || j.order?.kind === 'topup' || j.draft.count > 1));
        const active = !exceptions && j.pattern === id && !fallback;
        return (
          <B
            key={id}
            className={'j-option' + (active ? ' is-picked' : '')}
            act={'pattern-' + id}
            aria-pressed={active}
            onClick={() => (fallback ? openCase('first', 'return', id) : choosePattern(id))}
          >
            <span className="j-choice-icon">
              <Mark size={19} />
            </span>
            <span>
              <b>
                {p.title}
                {id === 'inline' && <em>推荐</em>}
              </b>
              <small>{fallback ? '切换到首次生图演示' : p.match}</small>
            </span>
            {active ? <RiCheckboxCircleFill size={17} /> : <RiArrowRightSLine size={15} />}
          </B>
        );
      })}
    </Choices>
  );
}
function SideHeading({ title, reason }: { title: string; reason: string }) {
  return (
    <div className="j-thesis">
      <h2>{title}</h2>
      <p>{reason}</p>
    </div>
  );
}
function PayRail() {
  const { j, send, checkStep, back, problem, patch } = useJ(),
    sc = scenes[j.scene],
    wallet = j.payWallet || checkStep === 'wallet';
  return (
    <>
      <SideHeading
        title={wallet ? '只补这一次的余额' : '带着原任务选购'}
        reason={
          wallet
            ? '充值增加 API 钱包余额。原来的会员等级、草稿和自动充值设置不变。'
            : '选购浮层保留五档月付和年付。把当前任务的最低档或补差价放到顶部，原稿留在下面。'
        }
      />
      {canPattern(j.scene) ? (
        <div className="j-pay-target">
          <h4>
            <RiShieldCheckLine size={16} />
            原稿已保留
          </h4>
          <Mini draft={j.draft} />
          <div className="j-sim-location" role="group" aria-label="模拟付款后所在位置">
            <h4>付款后，模拟三种去向</h4>
            <div>
              {(
                [
                  ['inline', '留在原稿'],
                  ['dialog', '稍后回来'],
                  ['away', '切到别处'],
                ] as const
              ).map(([key, title]) => (
                <B
                  act={'arrive-' + key}
                  key={key}
                  aria-pressed={j.pattern === key}
                  onClick={() => patch({ pattern: key })}
                >
                  {title}
                </B>
              ))}
            </div>
          </div>
          <p>
            {j.pattern === 'away'
              ? '留在资产库，先提示，不跳页、不自动生成。'
              : j.pattern === 'dialog'
                ? '离开较久，未授权时先确认是哪份原稿。'
                : '确认权益后留在同一份草稿，点一下继续。'}
          </p>
        </div>
      ) : (
        <div className="j-rail-list">
          <div>
            <RiRouteLine />
            <span>
              来自哪里
              <b>
                {sc.where} · {sc.label}
              </b>
            </span>
          </div>
          <div>
            <RiFocus3Line />
            <span>
              这次要解决<b>{sc.propose}</b>
            </span>
          </div>
          <div>
            <RiArrowGoBackLine />
            <span>
              完成后回到<b>{j.scene === 'annual' ? '已交付作品' : '创作入口'}</b>
            </span>
          </div>
        </div>
      )}
      <div className="j-rail-actions">
        {!wallet && checkStep !== 'checkout' && (
          <B act="go-bill" className="j-wide j-solid" onClick={() => send('buy')}>
            查看 {planName(sc.target)} 订单
            <RiArrowRightLine />
          </B>
        )}
        {!wallet && canTopup(j.scene) && (
          <B className="j-wide j-soft" act="switch-wallet" onClick={() => send('wallet')}>
            这次只想充值
          </B>
        )}
        <B className="j-wide j-soft" onClick={back} act="cancel">
          取消，看看原稿
        </B>
      </div>
      {!wallet && canOfferAuto(j.scene, j.draft, j.pattern) && (
        <p className="j-tipnote">确认订单时可勾选「生效后直接生成」。默认保留草稿，等用户确认。</p>
      )}
      <B className="j-tiplink" act="issue-pending" onClick={() => problem('pending')}>
        模拟已支付但未同步
        <RiArrowRightSLine />
      </B>
    </>
  );
}
function Reason({ title, body }: { title: string; body: string }) {
  return (
    <div className="j-foot-item">
      <b>{title}</b>
      <p>{body}</p>
    </div>
  );
}
function ReturnRail() {
  const { j, overlay, show, choosePattern, restore, verify, openCase } = useJ(),
    style = patterns[j.pattern];
  let heading = style.heading,
    reason = style.reason,
    quiet = style.quiet;
  if (j.order?.kind === 'topup' && j.pattern === 'inline') {
    heading = '到账的是钱包余额';
    reason = '充值没有改变会员等级。用到账金额、可用余额和扣费来源证明现在能继续。';
  }
  if (j.order?.kind === 'owner') {
    heading = '处理完，通知原来的创作者';
    reason = '所有者完成升级后，成员的原任务可以继续。成员不需要再找一遍项目。';
  }
  if (j.order?.kind === 'refresh') {
    heading = '等到了，也要接得上';
    reason = '额度恢复后再亮起生成按钮。把“等一等”做成完整路径。';
  }
  if (j.scene === 'annual') {
    heading = '作品已交付，就别再生成';
    reason = '只确认计费周期、下一次续费和权益变化。回到原作品，保留下载入口。';
    quiet = '不会因为转年付而重复生成作品。';
  }
  if (j.scene === 'browse') {
    heading = '主动购买，回到创作入口';
    reason = '没有待继续的任务。根据已开通的能力提供一个开始入口，避免出现空的任务确认框。';
    quiet = '不发送任何任务。';
  }
  if (j.order?.kind === 'trial') {
    heading = '先体验，再决定';
    reason = '试用是独立路径。明确本次使用的是 Lite，原模型和按量钱包都不会自动切换。';
  }
  if (j.order?.kind === 'use') {
    heading = '扣什么，生成前说一次';
    reason = '已有额度能用。只提示即将变化的扣费来源，用户确认后继续。';
  }
  if (j.phase === 'pending' || j.phase === 'sync') {
    heading = '收到了钱，还要确认能用';
    reason = '先确认原空间的实际权益。没有核实前，只显示进度，保留草稿和查询入口。';
    quiet = '同步中不允许重复付款或提交原任务。';
  }
  if (j.phase === 'unknown') {
    heading = '结果未明，先查原订单';
    reason = '返回页面只代表用户回来。先查原订单，确认付款和权益后再继续。';
    quiet = '不引导重复付款。';
  }
  if (j.phase === 'mismatch') {
    heading = '空间不对，先别开工';
    reason = '当前空间和订单归属不同。只提示切换，原任务与新空间相互隔离。';
    quiet = '不跨空间透露提示词，也不借用其他空间的余额。';
  }
  if (j.phase === 'updated') {
    heading = '用户改了稿，授权就暂停';
    reason = '订单已生效，但现在的描述和授权时不同。保留两份内容，让用户选择。';
    quiet = '文案、参考图、规格和计费来源任一改变，都重新确认。';
  }
  return (
    <>
      <SideHeading title={heading} reason={reason} />
      {canPattern(j.scene) ? <ReturnRows /> : <CaseRows period="post" />}
      {j.phase === 'ready' && j.pattern === 'dialog' && show !== 'resume' && (
        <B className="j-tiplink" onClick={() => choosePattern('dialog')}>
          再看确认窗
          <RiArrowRightSLine />
        </B>
      )}
      {j.phase === 'ready' && j.pattern === 'away' && (
        <B className="j-tiplink" onClick={restore}>
          回到原任务
          <RiArrowRightSLine />
        </B>
      )}
      {['pending', 'unknown', 'mismatch'].includes(j.phase) && (
        <B className="j-tiplink" onClick={verify}>
          模拟完成核对
          <RiArrowRightSLine />
        </B>
      )}
      {j.scene === 'annual' && (
        <B className="j-tiplink" onClick={() => openCase('first', 'return')}>
          看四种返回方式
          <RiArrowRightSLine />
        </B>
      )}
      <Reason title="什么时候停下来" body={quiet} />
      <B className="j-deep" act="exceptions" onClick={() => overlay('exceptions')}>
        <RiErrorWarningLine />
        异常与恢复
        <RiArrowRightSLine />
      </B>
    </>
  );
}
function PostRail() {
  const { j, overlay, openCase } = useJ(),
    c = quote(j.scene, j.draft, j.order),
    auto = j.pattern === 'auto' && j.order?.auto;
  const heading =
    j.phase === 'failed'
      ? '升级有效，生成单独重试'
      : j.phase === 'working'
        ? auto
          ? '只执行授权的那一次'
          : '只提交一次，进度留在原处'
        : j.scene === 'annual'
          ? '下一次续费，可以随时查'
          : j.scene === 'browse'
            ? '从已开通的能力开始'
            : c.wallet > 0
              ? '扣了多少钱，出图就能查'
              : '拿到作品，也能核对这次用量';
  const reason =
    j.phase === 'failed'
      ? '区分付款与生成。原任务没有产生结果时，核对用量后再重试。'
      : j.phase === 'working'
        ? '按钮切成进度，避免再次点击。完成后让用户直接看作品、查消耗。'
        : j.scene === 'annual'
          ? '账单里保留首年实付、剩余订期抵扣与续费价格。作品和下载入口不变。'
          : j.scene === 'browse'
            ? '用户可以主动发起第一次创作。后续只在有真实需求时给相应选择。'
            : '把本次扣费和作品放在一起。先让用户下载、继续编辑，后续建议等真实用量出现。';
  return (
    <>
      <SideHeading title={heading} reason={reason} />
      {auto && (
        <B className="j-tiplink" act="back-pattern" onClick={() => openCase(j.scene, 'return', 'inline')}>
          回看四种返回方式
          <RiArrowRightSLine />
        </B>
      )}
      <CaseRows period="post" />
      <Reason title="这一步看什么" body="付费后原任务完成率。另看重复提交、误扣费反馈和下载中断。" />
      <B className="j-deep" act="results" onClick={() => overlay('facts')}>
        <RiBarChartGroupedLine />
        验证计划与依据
        <RiArrowRightSLine />
      </B>
    </>
  );
}
function PreRail() {
  const { j, activate, overlay, openCase, patch, view, toggle } = useJ(),
    sc = scenes[j.scene],
    post = ['wallet', 'often', 'annual', 'expiry', 'ultra'].includes(j.scene);
  return (
    <>
      <SideHeading title={sc.title} reason={sc.reason} />
      {['first', 'unlock'].includes(j.scene) && (
        <B
          className="j-tiplink"
          act="entry"
          onClick={() => {
            view('task');
            patch({ hidden: true, cancelled: false });
            toggle('model');
          }}
        >
          回看选模型时的提示
          <RiArrowRightSLine />
        </B>
      )}
      {j.scene === 'member' && (
        <B className="j-tiplink" act="owner" onClick={() => activate('owner')}>
          模拟所有者已处理
          <RiArrowRightSLine />
        </B>
      )}
      {j.phase === 'deferred' && (
        <B className="j-tiplink" act="refresh" onClick={() => activate('refresh')}>
          模拟额度已恢复
          <RiArrowRightSLine />
        </B>
      )}
      {j.scene === 'often' && (
        <B className="j-tiplink" act="cost-trial" onClick={() => overlay('spent')}>
          看两期成本对比
          <RiArrowRightSLine />
        </B>
      )}
      {j.scene === 'trial' && (
        <B className="j-tiplink" onClick={() => openCase('first')}>
          看看试用已用完的状态
          <RiArrowRightSLine />
        </B>
      )}
      <CaseRows period={post ? 'post' : 'pre'} />
      <Reason title="什么时候不打扰" body={sc.quiet} />
      <B className="j-deep" act="original" onClick={() => overlay('original')}>
        <RiEyeLine />
        对照原版触发窗口
        <RiArrowRightSLine />
      </B>
    </>
  );
}
export function Rail() {
  const { stage, j, notes, compact, sheet, overlay, toggleNotes, memo, saveMemo } = useJ();
  const [editing, setEditing] = useState(false);
  const after = j.phase === 'before' && ['annual', 'often', 'wallet', 'expiry', 'ultra'].includes(j.scene);
  if (compact ? !sheet : !notes) return null;
  return (
    <>
      {compact && <div className="j-sheet-bg" onClick={toggleNotes} />}
      <aside className={'j-side' + (compact ? ' is-mobile' : '')} aria-label="设计思路">
        <div className="j-side-scroll" key={stage + j.scene + j.pattern + j.phase}>
          <div className="j-kicker">
            <b>
              <i />
              {after ? '付费后的再次决策' : headingKeys[stage]}
            </b>
            <span>
              {scenes[j.scene].who} · {scenes[j.scene].label}
            </span>
            {compact && <I label="关闭思路" icon={<RiCloseLine size={20} />} onClick={toggleNotes} />}
          </div>
          {stage === 'pre' ? (
            <PreRail />
          ) : stage === 'pay' ? (
            <PayRail />
          ) : stage === 'return' ? (
            <ReturnRail />
          ) : (
            <PostRail />
          )}
        </div>
        <div className={'j-side-bottom' + (editing ? ' editing' : '')}>
          {editing && (
            <div className="j-memo-wrap">
              <label htmlFor="journey-memo">我的备注 · 仅保存在本机</label>
              <textarea
                id="journey-memo"
                autoFocus
                placeholder="记下对这个场景的想法…"
                value={memo}
                onChange={(e) => saveMemo(e.target.value)}
              />
            </div>
          )}
          <div className="j-side-meta">
            <B act="memo" onClick={() => setEditing(!editing)}>
              <RiFileEditLine size={15} />
              {editing ? '收起备注' : memo ? '查看备注' : '加备注'}
            </B>
            <B onClick={() => overlay('facts')} act="evidence">
              演示数据 · v1.0
              <RiInformationLine size={14} />
            </B>
          </div>
        </div>
      </aside>
    </>
  );
}

type Filter = 'all' | 'pre' | 'return' | 'post';
const mapGroups: { id: Filter; name: string; summary: string; ids: Scene[] }[] = [
  {
    id: 'pre',
    name: '付费前',
    summary: '看当前任务缺什么',
    ids: ['first', 'unlock', 'once', 'text', 'trial', 'member', 'browse'],
  },
  { id: 'return', name: '返回时', summary: '按任务状态决定怎么接', ids: [] },
  { id: 'post', name: '付费后', summary: '用过，再谈下一笔', ids: ['wallet', 'often', 'annual', 'expiry', 'ultra'] },
];
export function FlowMap() {
  const { openCase, overlay, clear } = useJ();
  const [tab, setTab] = useState<Filter>('all');
  const rows = (list: Scene[]) =>
    list.map((id) => {
      const sc = scenes[id],
        Mark = marks[id];
      return (
        <B className="j-map-row" act={'map-' + id} key={id} onClick={() => openCase(id, 'pre')}>
          <span>
            <Mark size={17} />
            <span>
              <b>{sc.label}</b>
              <small>{sc.who}</small>
            </span>
          </span>
          <span>{sc.signal}</span>
          <span>{sc.where}</span>
          <strong>
            {sc.propose}
            <RiArrowRightUpLine size={16} />
          </strong>
        </B>
      );
    });
  return (
    <Panel label="触点地图" cls="j-map" close={clear}>
      <div className="j-map-head">
        <div>
          <span className="j-eyebrow">OpenDesign　/　商业化体验</span>
          <h2>同一张封面，三次判断</h2>
        </div>
        <B className="j-solid" act="story" onClick={() => openCase('first', 'pre')}>
          从首次生图开始 <RiArrowRightLine />
        </B>
      </div>
      <div className="j-map-tabs">
        {(
          [
            ['all', '全部'],
            ['pre', '付费前'],
            ['return', '返回时'],
            ['post', '付费后'],
          ] as const
        ).map(([id, title]) => (
          <B
            act={'tab-' + id}
            key={id}
            aria-pressed={id === tab}
            className={id === tab ? 'is-picked' : ''}
            onClick={() => setTab(id)}
          >
            {title}
          </B>
        ))}
        <span />
        <B onClick={() => overlay('original')}>原版对照</B>
        <B onClick={() => overlay('exceptions')}>异常</B>
        <B onClick={() => overlay('facts')}>验证</B>
      </div>
      <div className="j-map-content">
        {mapGroups.map(({ id, name, summary, ids }, index) =>
          tab !== 'all' && tab !== id ? null : (
            <section className="j-map-group" key={id}>
              <h3>
                <em>0{index + 1}</em>
                {name}
                <strong>{summary}</strong>
              </h3>
              {id === 'return' ? (
                <>
                  <div className="j-map-returns">
                    {patternList.map((key) => {
                      const p = patterns[key],
                        Mark = stepsGraphic[key];
                      return (
                        <B
                          className="j-map-choice"
                          key={key}
                          act={'map-return-' + key}
                          onClick={() => openCase('first', 'return', key)}
                        >
                          <Mark size={20} />
                          <small>{p.match}</small>
                          <b>
                            {p.title}
                            <RiArrowRightUpLine size={15} />
                          </b>
                        </B>
                      );
                    })}
                  </div>
                  <div className="j-reason-bar">
                    先核对付款空间，再确认原模型和余额。内容变更、费用来源改变时重新确认。
                    <B onClick={() => overlay('reason')}>
                      查看判断顺序
                      <RiArrowRightSLine />
                    </B>
                  </div>
                </>
              ) : (
                <>
                  <div className="j-map-labels">
                    <span>用户与场景</span>
                    <span>何时触发</span>
                    <span>放在哪里</span>
                    <span>主动作</span>
                  </div>
                  {id === 'post' && (
                    <B className="j-map-row" act="map-result" onClick={() => openCase('first', 'post')}>
                      <span>
                        <RiCheckboxCircleFill size={17} />
                        <span>
                          <b>首次兑现</b>
                          <small>刚开通</small>
                        </span>
                      </span>
                      <span>原任务生成完成</span>
                      <span>作品下方</span>
                      <strong>
                        核对本次用量
                        <RiArrowRightUpLine size={16} />
                      </strong>
                    </B>
                  )}
                  {rows(ids)}
                </>
              )}
            </section>
          ),
        )}
        <div className="j-map-end">
          先验证首次生图、补差升档与临时补量。稳定月付和持续超额单独验证，避免重复打扰。
          <Jump onClick={() => overlay('facts')}>看验证方案</Jump>
        </div>
      </div>
    </Panel>
  );
}
export function ReviewDialogs() {
  const { j, show, overlay, clear, openCase, problem } = useJ();
  if (show === 'flow') return <FlowMap />;
  if (show === 'original')
    return (
      <Panel title="原版为什么让人犹豫" cls="j-evidence">
        <p className="j-gray">同一版工作台，两个真实预览。点击下面的改法，直接体验对应场景。</p>
        <div className="j-originals">
          {(
            [
              [
                'first',
                plan,
                '“Go 也能做这张图吗？”',
                '当前任务要 Plus，促销却从 Go 讲起。先写最低可用档，再给完整对比。',
                '看首次生图',
              ],
              [
                'once',
                balance,
                '“我是要等，还是要买？”',
                '余额与每周配额混在一起。先核对可用来源，再显示恢复时间和补量选择。',
                '看临时用完',
              ],
            ] as const
          ).map(([id, img, title, body, cta]) => (
            <article key={id}>
              <div>
                <img src={img} alt="原版 OpenDesign 工作台限制提示" />
              </div>
              <h3>{title}</h3>
              <p>{body}</p>
              <B className="j-soft" act={'origin-' + id} onClick={() => openCase(id)}>
                {cta}
                <RiArrowRightLine />
              </B>
            </article>
          ))}
        </div>
        <div className="j-detail-bottom">
          <span>本地原版 · main 5c7fb6ef · previewGate</span>
          <Jump onClick={() => overlay('flow')}>触点地图</Jump>
        </div>
      </Panel>
    );
  if (show === 'reason')
    return (
      <Panel title="返回后，按什么顺序判断" cls="j-review-box">
        <p className="j-gray">能不能执行，看原任务。用哪种提示，看用户回来时在做什么。</p>
        <div className="j-matrix">
          {(
            [
              ['付款还没确认', '保留订单，只查状态', 'unknown'],
              ['空间与订单不同', '提示回到付款空间', 'mismatch'],
              ['新权益还没同步', '只显示进度，保留原稿', 'pending'],
              ['任务已经开始', '找回现有进度，禁止重发', 'working'],
              ['草稿在付款时变了', '保留两版，请用户选', 'updated'],
              ['用户已切到别处', '留在当前页，给找回入口', 'away'],
              ['已授权且原条件不变', '自动继续一次', 'auto'],
              ['需要再核对任务', '小窗确认后生成', 'dialog'],
              ['仍在原稿，没有授权', '原位解锁，等用户点生成', 'inline'],
            ] as const
          ).map(([a, b, id], i) => (
            <B
              key={id}
              onClick={() => {
                if (id === 'working') openCase('first', 'return', 'auto');
                else if (id === 'unknown' || id === 'mismatch' || id === 'pending' || id === 'updated') problem(id);
                else openCase('first', 'return', id);
              }}
            >
              <em>0{i + 1}</em>
              <span>{a}</span>
              <strong>{b}</strong>
              <RiArrowRightSLine />
            </B>
          ))}
        </div>
        <HintCard>
          窗口重新获得焦点只负责发起核对。套餐升级看模型是否可用，充值看余额，月转年看周期。相同订单只处理一次。
        </HintCard>
      </Panel>
    );
  if (show === 'exceptions')
    return (
      <Panel title="异常与恢复" cls="j-review-box">
        <p className="j-gray">用首次生图演示。试试关掉提示、切换空间，或修改草稿。</p>
        <div className="j-edge-list">
          {(
            [
              ['cancel', '取消购买', '回到原稿，不追着弹窗。', RiArrowGoBackLine],
              ['unknown', '付款结果未知', '先查询原订单，不重复扣款。', RiBankCardLine],
              ['pending', '已支付，权益同步中', '停在原任务，允许继续编辑。', RiLoader4Line],
              ['mismatch', '回到了另一个空间', '先切回付款空间，再核对任务。', RiGroupLine],
              ['updated', '付款期间改过稿', '暂停自动续做，保留两份描述。', RiFileEditLine],
              ['failed', '已开通，生成未完成', '保留新权益，核对任务后再试。', RiErrorWarningLine],
            ] as const
          ).map(([id, a, b, Mark]) => (
            <B className="j-option" key={id} act={'error-' + id} onClick={() => problem(id)}>
              <span className="j-choice-icon">
                <Mark size={19} />
              </span>
              <span>
                <b>{a}</b>
                <small>{b}</small>
              </span>
              <RiArrowRightSLine />
            </B>
          ))}
        </div>
        <div className="j-detail-bottom">
          <B className="j-text-link" onClick={() => overlay('flow')}>
            返回触点地图
          </B>
          <B className="j-soft" onClick={clear}>
            回到当前场景
          </B>
        </div>
      </Panel>
    );
  if (show === 'facts')
    return (
      <Panel title="上线后，怎样判断是否有效" cls="j-review-box j-info-box">
        <div className="j-metrics">
          <span>核心指标 · 同一工作空间、同一原任务去重</span>
          <h3>付费后，原任务完成了吗？</h3>
          <div>
            <b>实付后 10 分钟内完成的原任务数</b>
            <b>因受阻而付款的原任务数</b>
          </div>
          <small>10 分钟是首轮观察窗口。长任务另看成功提交率与最终完成率。</small>
        </div>
        <section>
          <h3>先测触发，再测返回</h3>
          <p>
            <b>实验一　</b>保持选购页一致，比较原弹窗与按需提示。看每百个受阻任务带来的实付、完成数和放弃数。
          </p>
          <p>
            <b>实验二　</b>只在同页、未授权的任务里比较原位解锁和确认窗。看完成率、返回到提交耗时、重复提交和误扣反馈。
          </p>
          <p>
            <b>后续　</b>稳定月付与连续超额分开测。看次周期留存、退款与下载完成率。没有真实数据前不预设提升。
          </p>
        </section>
        <section>
          <h3>当前场景</h3>
          <p>
            {scenes[j.scene].measure}。{scenes[j.scene].quiet}
          </p>
        </section>
        <section>
          <h3>演示边界</h3>
          <p>
            选购采用 E 版 v0.6.1，沿用 2026 年 12
            月的五档价格快照。账户、抵扣、费用、资格、历史和生成结果均为本地样例。改写描述会保留内容，结果取自预制插画。
          </p>
          <p>
            生产环境需按订单、空间、任务和草稿版本核对，服务端保证同一请求只执行一次。原型只在本页模拟，不接收订单或发送数据。
          </p>
        </section>
        <div className="j-sources">
          {[
            ['套餐页', 'https://open-design.ai/zh/pricing/'],
            ['计费帮助', 'https://open-design.ai/zh/help/billing/'],
            ['额度说明', 'https://open-design.ai/zh/model-credits/'],
          ].map(([a, b]) => (
            <a key={a} target="_blank" rel="noreferrer" href={b}>
              {a}
              <RiArrowRightUpLine size={14} />
            </a>
          ))}
        </div>
      </Panel>
    );
  return null;
}
function HintCard({ children }: { children: ReactNode }) {
  return <div className="j-callout">{children}</div>;
}
