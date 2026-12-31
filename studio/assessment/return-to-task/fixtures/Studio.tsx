import { useState, useRef, type ReactNode } from 'react';
import {
  RiFolder3Line,
  RiArrowDownSLine,
  RiHistoryLine,
  RiSunLine,
  RiMoonLine,
  RiArrowRightSLine,
  RiCheckLine,
  RiAddLine,
  RiImageLine,
  RiLayoutLeftLine,
  RiArrowLeftLine,
  RiGroupLine,
  RiFlashlightLine,
  RiFileTextLine,
  RiCloseLine,
  RiArrowRightLine,
  RiCheckboxCircleFill,
  RiFullscreenLine,
  RiLockLine,
  RiTimeLine,
  RiSparklingFill,
  RiArrowUpLine,
  RiAspectRatioLine,
  RiStackLine,
  RiBankCardLine,
  RiWallet3Line,
  RiErrorWarningLine,
  RiDownload2Line,
  RiExpandHorizontalLine,
  RiInformationLine,
  RiArrowGoBackLine,
  RiPencilLine,
  RiContractLeftRightLine,
} from 'open-design-ui/icons';
import { B, I, Brand, Busy, Mini, day, dawn, identity, useJ, type Pop, type Journey } from './ui';
import {
  activated,
  fmtCents,
  formatMoney,
  imageSize,
  modelNames,
  planName,
  quote,
  scenes,
  seedream,
  type Job,
  type Scene,
} from './model';

export const story =
  '天刚亮，岸边的孩子就把信折成了一艘纸船。他在船头画了一个红色的三角，和爸爸值守的灯塔一样。第一道潮水漫过脚背时，他松开了手。';
const project = (j: Job) => (j.scene === 'text' ? '潮汐来信 · 开场白' : '潮汐来信 · 封面');
const needPlan = (j: Job) => !j.order && ['first', 'unlock', 'trial', 'member'].includes(j.scene);
const noSubmit = (j: Job) =>
  ['working', 'sync', 'mismatch', 'unknown', 'updated', 'pending', 'deferred'].includes(j.phase);
const isDone = (j: Job) => j.phase === 'result' || j.scene === 'annual';
const isOrderActive = (j: Job) => Boolean(j.order && !['pending', 'unknown', 'mismatch', 'sync'].includes(j.phase));
const actualTier = (j: Job) => (isOrderActive(j) && j.order ? j.order.tier : scenes[j.scene].started);
const statusLabel = (j: Job) =>
  j.phase === 'working'
    ? '生成中'
    : isDone(j)
      ? '已完成'
      : j.phase === 'deferred'
        ? '等额度恢复'
        : j.phase === 'ready'
          ? '可继续'
          : j.phase === 'failed'
            ? '待重试'
            : ['pending', 'sync'].includes(j.phase)
              ? '正在同步'
              : '草稿';
export function SideNav() {
  const { j, dark, pane, view, toggleTheme, overlay, restore } = useJ();
  const [mini, setMini] = useState(false);
  const isText = j.scene === 'text',
    mismatch = j.phase === 'mismatch',
    browse = j.scene === 'browse';
  return (
    <nav className={'j-studio-nav' + (mini ? ' j-collapsed' : '')} aria-label="工作台导航">
      <div className="j-brand-row">
        <B className="j-brand" act="home" aria-label="OpenDesign 任务" onClick={() => view('history')}>
          <img alt="OpenDesign" className="j-wordmark" src={dark ? identity.white : identity.black} />
          <img alt="" className="j-symbol" src={identity.mark} />
        </B>
        <I
          className="j-fold"
          label={mini ? '展开导航' : '收起导航'}
          icon={<RiLayoutLeftLine size={16} />}
          onClick={() => setMini(!mini)}
        />
      </div>
      <div className="j-studio-links">
        <B title="创作" act="create" onClick={restore} className="j-navitem">
          <RiAddLine size={18} />
          <span>创作</span>
        </B>
        <B
          title="资产库"
          act="assets"
          onClick={() => view('assets')}
          className={'j-navitem' + (pane === 'assets' ? ' selected' : '')}
        >
          <RiFolder3Line size={17} />
          <span>资产库</span>
        </B>
        <B
          title="任务记录"
          act="history"
          onClick={() => view('history')}
          className={'j-navitem' + (pane === 'history' ? ' selected' : '')}
        >
          <RiHistoryLine size={18} />
          <span>任务记录</span>
          {j.pattern === 'away' && <i />}
        </B>
        {!mismatch && (
          <>
            <h5>工作室</h5>
            <B
              title={isText ? '文案创作' : '图片创作'}
              className={'j-navitem' + (pane === 'task' ? ' selected' : '')}
              onClick={restore}
            >
              {isText ? <RiFileTextLine size={18} /> : <RiImageLine size={18} />}
              <span>{isText ? '文案' : '图片'}</span>
            </B>
          </>
        )}
      </div>
      {!browse && !mismatch && (
        <div className="j-nav-drafts">
          <h5>最近任务</h5>
          <B onClick={restore} act="resume-nav" className={'j-nav-draft' + (pane === 'task' ? ' active' : '')}>
            <span>{isText ? <RiFileTextLine size={17} /> : <img src={isDone(j) ? dawn : day} alt="" />}</span>
            <span>
              <b>潮汐来信</b>
              <small>
                {isText ? '开场白' : '封面'} · {statusLabel(j)}
              </small>
            </span>
            {j.pattern === 'away' && <i />}
          </B>
        </div>
      )}
      <div className="j-studio-foot">
        <B className="j-navitem" title={dark ? '浅色模式' : '深色模式'} onClick={toggleTheme} act="theme">
          {dark ? <RiSunLine size={17} /> : <RiMoonLine size={17} />}
          <span>{dark ? '浅色模式' : '深色模式'}</span>
        </B>
        <B title="演示说明" className="j-navitem" onClick={() => overlay('facts')}>
          <RiInformationLine size={17} />
          <span>演示说明</span>
        </B>
      </div>
    </nav>
  );
}
export function WorkHeader() {
  const { j, pane, view, overlay, dark, toggleTheme, pay, restore, embedded } = useJ();
  const active = actualTier(j),
    locked = j.phase === 'mismatch',
    member = j.scene === 'member';
  const name = locked
    ? '云杉工作室'
    : pane === 'assets'
      ? '资产库'
      : pane === 'history'
        ? '任务记录'
        : j.scene === 'browse'
          ? '创作'
          : j.scene === 'text'
            ? '开场白'
            : '封面设计';
  const canBuy = j.phase === 'before' && !member && ['first', 'text', 'trial', 'browse', 'unlock'].includes(j.scene);
  return (
    <header className="j-work-header">
      <div className="j-crumb">
        {pane !== 'task' ? (
          <I label="返回原任务" act="goto-task" icon={<RiArrowLeftLine size={18} />} onClick={restore} />
        ) : (
          <I
            label="任务记录"
            act="mobile-tasks"
            className="j-mobile-btn"
            icon={<RiHistoryLine size={19} />}
            onClick={() => view('history')}
          />
        )}
        {!locked && pane === 'task' && j.scene !== 'browse' && (
          <>
            <B act="project" onClick={() => view('history')}>
              潮汐来信
            </B>
            <RiArrowRightSLine size={15} />
          </>
        )}
        <b>{name}</b>
      </div>
      <div className="j-head-actions">
        {embedded && (
          <B act="transfer" onClick={() => overlay('transfer')}>
            <RiArrowGoBackLine size={16} />
            回工作台
          </B>
        )}
        <I
          className="j-mobile-btn"
          label={dark ? '浅色模式' : '深色模式'}
          icon={dark ? <RiSunLine size={17} /> : <RiMoonLine size={17} />}
          onClick={toggleTheme}
        />
        {!locked && canBuy && (
          <B className="j-pricing" act="pricing" onClick={() => pay(false)}>
            定价
          </B>
        )}
        {!locked && (
          <B className="j-account" act="account" title="我的套餐与用量" onClick={() => overlay('account')}>
            <span>
              {embedded ? '演示 · ' : ''}
              {member ? '团队空间' : planName(active)}
            </span>
            <span className={'j-avatar' + (isOrderActive(j) ? ' live' : '')}>
              <span>{member ? '岛' : 'M'}</span>
            </span>
          </B>
        )}
      </div>
    </header>
  );
}
export function Art({
  result = false,
  big = false,
  compare = false,
  ratio = '16:9',
  index = 0,
}: {
  result?: boolean;
  big?: boolean;
  compare?: boolean;
  ratio?: string;
  index?: number;
}) {
  const [cut, setCut] = useState(48);
  const box = useRef<HTMLDivElement>(null);
  const place = (clientX: number) => {
    if (box.current) {
      const r = box.current.getBoundingClientRect();
      setCut(Math.max(0, Math.min(100, Math.round((100 * (clientX - r.left)) / r.width))));
    }
  };
  const shape = ratio.replace(':', ' / ');
  return (
    <div
      className={'j-art' + (big ? ' is-zoom' : '') + (compare ? ' is-comparing' : '')}
      style={
        {
          aspectRatio: shape,
          '--art-ratio': String(+ratio.split(':')[0] / +ratio.split(':')[1]),
        } as React.CSSProperties
      }
      ref={box}
      onPointerDown={(ev) => {
        if (compare) {
          ev.currentTarget.setPointerCapture(ev.pointerId);
          place(ev.clientX);
        }
      }}
      onPointerMove={(ev) => {
        if (compare && ev.currentTarget.hasPointerCapture(ev.pointerId)) place(ev.clientX);
      }}
    >
      <img
        src={result || compare ? dawn : day}
        className={result || compare ? undefined : 'j-keyframe'}
        alt={result || compare ? '晨光里驶向灯塔的红白纸船' : '纸船启航的竖屏分镜'}
        draggable={false}
        style={index ? { objectPosition: '77% 43%', transform: 'scale(1.24)', transformOrigin: '77% 43%' } : undefined}
      />
      {compare && (
        <>
          <div className="j-compare-original" style={{ clipPath: `inset(0 ${100 - cut}% 0 0)` }}>
            <img
              src={day}
              className="j-keyframe"
              alt="原始分镜里的纸船"
              draggable={false}
              style={
                index ? { objectPosition: '77% 43%', transform: 'scale(1.24)', transformOrigin: '77% 43%' } : undefined
              }
            />
          </div>
          <span
            className="j-cut"
            style={{ left: cut + '%' }}
            tabIndex={0}
            role="slider"
            aria-label="比较改稿前后"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={cut}
            onKeyDown={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
                e.preventDefault();
                setCut(
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? 100
                      : Math.max(0, Math.min(100, cut + (e.key === 'ArrowLeft' ? -5 : 5))),
                );
              }
            }}
          >
            <span>
              <RiExpandHorizontalLine size={22} />
            </span>
          </span>
          {cut > 15 && <b className="j-art-tag">原图</b>}
          {cut < 85 && <b className="j-art-tag end">生成结果</b>}
        </>
      )}
    </div>
  );
}
function TextArt({ result }: { result: boolean }) {
  return (
    <article className="j-paper">
      <div className="j-paper-art">
        <img src={result ? dawn : day} alt="" />
      </div>
      <div className="j-paper-copy">
        <small>潮汐来信　/　第一章</small>
        <h2>寄往灯塔的信</h2>
        {result ? (
          <p>{story}</p>
        ) : (
          <p className="j-placeholder">
            一封没有邮票的信，要去海湾的另一边。
            <br />
            场景元素　纸船、灯塔、清晨的海湾。
          </p>
        )}
      </div>
    </article>
  );
}
export function Canvas() {
  const { j, overlay, download, patch } = useJ();
  const text = j.scene === 'text',
    result = isDone(j),
    work = j.phase === 'working';
  const index = j.take;
  return (
    <div className={'j-canvas' + (result ? ' j-completed' : '')}>
      <div className="j-artboard">
        {text ? (
          <TextArt result={result} />
        ) : (
          <div
            className="j-art-host"
            style={
              {
                '--frame-ratio': String(result ? +j.draft.ratio.split(':')[0] / +j.draft.ratio.split(':')[1] : 16 / 9),
              } as React.CSSProperties
            }
          >
            <Art result={result} ratio={result ? j.draft.ratio : '16:9'} index={index} />
            <div className="j-art-overlay">
              <span className="j-art-tag">
                {result
                  ? j.scene === 'annual'
                    ? '已交付'
                    : index
                      ? '生成结果 · 近景'
                      : '生成结果'
                  : j.draft.ref
                    ? '参考图'
                    : '项目原图'}
              </span>
              <I
                label="放大查看"
                act="zoom"
                className="j-art-open"
                icon={<RiFullscreenLine size={18} />}
                onClick={() => overlay('zoom')}
              />
            </div>
            <B className="j-full-target" act="picture" aria-label="打开图片预览" onClick={() => overlay('zoom')}>
              <span />
            </B>
          </div>
        )}
        {work && (
          <div className="j-render">
            <div className="j-loader">
              <Busy />
              {j.pattern === 'auto' ? '正在按授权生成' : '正在生成'}
              {text ? '开场白' : '封面'}
              <div>
                <i />
              </div>
            </div>
          </div>
        )}
      </div>
      {result && (
        <div className="j-tools">
          <span className="j-filename">
            {text ? '第一章 · 开场白' : '潮汐来信 · 封面'}
            <span>{text ? '文案' : imageSize(j.draft.model) + ' · ' + j.draft.ratio}</span>
          </span>
          {!text && j.draft.count === 2 && (
            <B act="next-pic" onClick={() => patch({ take: 1 - index })}>
              {index + 1} / 2 <RiArrowRightSLine />
            </B>
          )}
          {!text && (
            <B act="compare" className="j-soft" onClick={() => overlay('compare')}>
              <RiContractLeftRightLine size={17} />
              对比
            </B>
          )}
          <B className="j-solid" act="download" onClick={() => download(text ? 'text' : 'dawn')}>
            <RiDownload2Line size={16} />
            {text ? '下载文案' : '下载图片'}
          </B>
        </div>
      )}
    </div>
  );
}
function OptionBox({
  which,
  label,
  children,
  caption,
  locked = false,
  className = '',
}: {
  which: Pop;
  label: ReactNode;
  caption: string;
  children: ReactNode;
  locked?: boolean;
  className?: string;
}) {
  const { pop, toggle, j } = useJ();
  return (
    <div className={'j-drop ' + className}>
      <B
        className="j-pick"
        title={caption}
        aria-label={caption}
        act={'pick-' + which}
        aria-expanded={pop === which}
        disabled={j.phase === 'working'}
        onClick={() => toggle(which)}
      >
        {label}
        {locked && <RiLockLine size={14} className="j-attention" />}
        <RiArrowDownSLine size={14} />
      </B>
      {pop === which && (
        <div className={'j-menu j-menu-' + which}>
          <h5>{caption}</h5>
          {children}
        </div>
      )}
    </div>
  );
}
function Picker() {
  const { j, edit, toggle, activate } = useJ();
  const d = j.draft,
    text = j.scene === 'text',
    tier = actualTier(j),
    star = j.scene === 'trial' && !j.order;
  const choices = text ? [3] : j.order?.kind === 'trial' ? [2] : star ? [0, 2, seedream, 1] : [seedream, 0, 1];
  return (
    <>
      <OptionBox
        which="model"
        caption="选择模型"
        className={'j-model' + (j.phase === 'ready' ? ' newly' : '')}
        locked={needPlan(j)}
        label={
          <>
            <Brand model={d.model} />
            <span>{modelNames[d.model]}</span>
            {j.hidden && needPlan(j) && <small>{j.scene === 'member' ? '需开通' : 'Plus 起'}</small>}
            {j.phase === 'ready' && j.order?.kind === 'subscribe' && <RiCheckLine size={15} className="j-good" />}
          </>
        }
      >
        {choices.map((i) => {
          const locked = i !== 2 && i !== 3 && tier < 1;
          const trial = i === 2;
          return (
            <B
              key={i}
              act={'model-' + i}
              onClick={() => {
                toggle('none');
                if (trial && !j.order) {
                  activate('trial');
                  return;
                }
                edit({ model: i });
              }}
            >
              <Brand model={i} />
              <span>{modelNames[i]}</span>
              <small>
                {locked
                  ? j.scene === 'member'
                    ? '需所有者处理'
                    : 'Plus 起'
                  : trial
                    ? '可试用'
                    : text
                      ? '文字'
                      : j.order?.days && i === 0
                        ? '限期无限用'
                        : '按量'}
              </small>
              {i === d.model ? <RiCheckLine size={15} /> : locked && <RiLockLine size={14} />}
            </B>
          );
        })}
        {needPlan(j) && (
          <p>{j.scene === 'member' ? '联系空间所有者开通。' : '选择模型不扣费，生成前可查看适用套餐。'}</p>
        )}
      </OptionBox>
      {!text && (
        <>
          <OptionBox
            which="ratio"
            caption="画幅与清晰度"
            label={
              <>
                <RiAspectRatioLine size={16} />
                <span>{d.ratio}</span>
                <small>{imageSize(d.model)}</small>
              </>
            }
          >
            {['16:9', '4:3', '1:1'].map((k) => (
              <B
                key={k}
                act={'ratio-' + k}
                onClick={() => {
                  edit({ ratio: k });
                  toggle('none');
                }}
              >
                {k} <span>{k === '16:9' ? '横版封面' : k === '4:3' ? '横版插图' : '正方形'}</span>
                {k === d.ratio && <RiCheckLine />}
              </B>
            ))}
            <p>示例采用 {imageSize(d.model)} 输出</p>
          </OptionBox>
          <OptionBox
            which="quantity"
            caption="生成数量"
            label={
              <>
                <RiStackLine size={16} />
                {d.count} 张
              </>
            }
          >
            {(j.order?.kind === 'trial' || star ? [1] : [1, 2]).map((n) => (
              <B
                key={n}
                act={'count-' + n}
                onClick={() => {
                  edit({ count: n });
                  toggle('none');
                }}
              >
                <span>{n} 张</span>
                {n === d.count && <RiCheckLine />}
              </B>
            ))}
          </OptionBox>
        </>
      )}
    </>
  );
}
export function priceLabel(j: Job) {
  const c = quote(j.scene, j.draft, j.order);
  if (c.blocked) return '';
  if (c.free) return c.source;
  if (c.wallet > 0) return c.gift > 0 ? `钱包约 ${fmtCents(c.wallet)}` : `钱包约 ${fmtCents(c.total)}`;
  return '预计用 ' + fmtCents(c.gift);
}
export function generateLabel(j: Job) {
  if (j.phase === 'working') return '生成中';
  if (j.phase === 'pending' || j.phase === 'unknown' || j.phase === 'sync') return '确认中';
  if (j.phase === 'deferred') return '等待恢复';
  if (j.phase === 'failed') return '重新生成';
  if (j.phase === 'updated') return '确认原稿';
  if (j.scene === 'text') return '继续写作';
  return j.phase === 'ready' ? '继续生成' : '生成图片';
}
export function Composer() {
  const { j, edit, main, overlay, show } = useJ();
  const text = j.scene === 'text',
    d = j.draft;
  const locked = needPlan(j),
    pre = j.phase === 'before',
    cost = quote(j.scene, d, j.order);
  const costLabel = (j.order && j.phase === 'ready') || (pre && ['wallet', 'expiry'].includes(j.scene));
  return (
    <div className={'j-composer' + (j.phase === 'ready' ? ' is-ready' : '')}>
      <div className="j-editor">
        {!text && (
          <B
            act="reference"
            aria-label={d.ref ? '更换参考图' : '添加参考图'}
            className={'j-thumb' + (d.ref ? '' : ' empty')}
            disabled={j.phase === 'working' || (j.scene === 'trial' && !j.order) || j.order?.kind === 'trial'}
            onClick={() => overlay('choose')}
          >
            {d.ref ? <img src={day} alt="参考图" /> : <RiAddLine size={20} />}
          </B>
        )}
        <textarea
          rows={2}
          aria-label="创作描述"
          value={d.prompt}
          placeholder={text ? '给出文案要求…' : '想把这张图改成什么样？'}
          maxLength={2000}
          spellCheck={false}
          onChange={(e) => edit({ prompt: e.currentTarget.value })}
          readOnly={j.phase === 'working'}
          onKeyDown={(e) => {
            if (
              (e.metaKey || e.ctrlKey) &&
              !e.nativeEvent.isComposing &&
              e.key === 'Enter' &&
              !noSubmit(j) &&
              d.prompt.trim()
            )
              main();
          }}
        />
      </div>
      <div className="j-composer-tools">
        <div className="j-pickers">
          <Picker />
        </div>
        <div className="j-send-group">
          {costLabel && !cost.blocked && (
            <B act="estimate" className="j-estimate" onClick={() => overlay('usage')}>
              {priceLabel(j)}
              <RiInformationLine size={14} />
            </B>
          )}
          <B
            className={'j-generate' + (locked ? ' locked' : '')}
            data-live={j.phase === 'ready'}
            act="main"
            onClick={main}
            disabled={noSubmit(j) || !d.prompt.trim() || show === 'resume'}
          >
            {j.phase === 'working' ? (
              <Busy />
            ) : locked ? (
              <RiLockLine size={16} />
            ) : text ? (
              <RiArrowUpLine size={17} />
            ) : (
              <RiSparklingFill size={16} />
            )}
            {generateLabel(j)}
          </B>
        </div>
      </div>
    </div>
  );
}

export function preDetails(j: Job) {
  const model = modelNames[j.draft.model],
    cost = quote(j.scene, j.draft, j.order);
  const data: Record<Scene, [string, string, string, string]> = {
    first: [model + ' 需 Go Plus', '首月 $16，次月起 $20/月。含 $20/月赠送额度。', '查看套餐', '留在草稿'],
    unlock: ['从 Go 升至 Plus，预计补 $15', '月付 $20，原套餐剩余天数抵 $5。', '查看差价', '继续编辑'],
    once: ['赠送额度用完了，3 天后恢复', '会员赠送额度与 API 钱包均为 $0。', '单次充值', '等额度恢复'],
    text: ['试用已用完，Go 可继续写', '首月 $8，次月起 $10/月。', '查看 Go', '按量充值'],
    trial: ['还有可用的 Lite 试用', '可先试 1 张。当前模型需 Go Plus。', '用 Lite 试试', '查看 Plus'],
    member: ['这个模型需要空间所有者开通', '只复制空间和模型需求，草稿不会发出。', '复制需求', '留在草稿'],
    wallet: [
      '这次会用到 API 钱包',
      '预计 ' + fmtCents(cost.total) + '，赠送抵 ' + fmtCents(cost.gift) + '，钱包扣 ' + fmtCents(cost.wallet) + '。',
      '查看明细',
      '暂不生成',
    ],
    often: [
      '近两期月均支出 $110',
      '含 $20 月费和 $90 按量使用。按相同用量，Pro 预计每月省 $10。',
      '比较成本',
      '只充一次',
    ],
    annual: ['会再用 9 个月以上吗？', 'Go Plus 首年 $168，比标准月付全年少 $72。次年 $240。', '对比年付', '保留月付'],
    expiry: [
      '限期无限用已结束',
      '本次预计从会员赠送额度扣 ' + fmtCents(cost.total) + '，不会扣钱包。',
      '查看用量',
      '暂不生成',
    ],
    ultra: ['可用余额已用完，3 天后恢复', '当前任务按量计费，套餐保持 Go Ultra。', '单次充值', '等额度恢复'],
    browse: ['了解套餐', '五档月付、年付自由选择。', '查看定价', '返回创作'],
  };
  return data[j.scene];
}
export function firstAction(a: Journey) {
  const { j, activate, pay, overlay } = a;
  if (['once', 'ultra'].includes(j.scene)) pay(true);
  else if (j.scene === 'trial') activate('trial');
  else if (j.scene === 'member') overlay('copy');
  else if (j.scene === 'often') overlay('spent');
  else if (j.scene === 'annual') overlay('annual');
  else if (['wallet', 'expiry'].includes(j.scene)) overlay('usage');
  else pay();
}
export function secondAction(a: Journey) {
  const { j, pay, patch, clear, say } = a;
  clear();
  if (j.scene === 'text' || j.scene === 'often') pay(true);
  else if (['once', 'ultra'].includes(j.scene)) {
    patch({ phase: 'deferred', hidden: false });
    say('草稿已保留，额度恢复后可以继续');
  } else if (j.scene === 'trial') pay(false);
  else {
    patch({ hidden: true });
    say(j.scene === 'annual' ? '已保留月付，14 天内不再提示' : '已保留原稿');
  }
}
function Notice({
  tone = '',
  icon,
  heading,
  body,
  action,
  close,
}: {
  tone?: string;
  icon: ReactNode;
  heading: string;
  body?: ReactNode;
  action?: ReactNode;
  close?: () => void;
}) {
  return (
    <div role="status" className={'j-notice ' + tone}>
      <div className="j-notice-icon">{icon}</div>
      <div className="j-notice-copy">
        <strong>{heading}</strong>
        {body && <span>{body}</span>}
      </div>
      {action && <div className="j-notice-acts">{action}</div>}
      {close && (
        <I act="dismiss" label="收起提示" className="j-notice-x" icon={<RiCloseLine size={17} />} onClick={close} />
      )}
    </div>
  );
}
export function NoticeSlot() {
  const a = useJ(),
    { j, patch, overlay, verify, activate, say } = a;
  const { phase, scene, order } = j;
  const [title, sub, primary, secondary] = preDetails(j);
  if (phase === 'working')
    return (
      <Notice
        tone="good"
        icon={<Busy />}
        heading={j.pattern === 'auto' ? '已按授权提交 1 次' : '任务已提交'}
        body={order && activated(scene, j.draft, order)[0]}
        action={
          <B className="j-notice-link" onClick={() => overlay('usage')}>
            查看任务
          </B>
        }
      />
    );
  if (phase === 'failed')
    return (
      <Notice
        tone="warn"
        icon={<RiErrorWarningLine />}
        heading="图片未生成，Go Plus 仍然有效"
        body="本次未扣额度，可用原稿重试。"
        action={
          <B onClick={() => overlay('usage')} className="j-notice-link">
            核对用量
          </B>
        }
      />
    );
  if (phase === 'updated')
    return (
      <Notice
        tone="warn"
        icon={<RiFileTextLine />}
        heading="付款期间修改过草稿"
        body="套餐已生效，自动生成已暂停。"
        action={
          <B act="review-draft" onClick={() => overlay('draft')} className="j-solid">
            选择草稿
          </B>
        }
      />
    );
  if (phase === 'deferred')
    return (
      <Notice
        icon={<RiTimeLine />}
        heading="草稿已保留"
        body="3 天后，会员赠送额度恢复。"
        action={
          <>
            <B className="j-notice-link" act="later-charge" onClick={() => a.pay(true)}>
              现在充值
            </B>
            <B className="j-soft" act="restore-time" onClick={() => activate('refresh')}>
              模拟 3 天后
            </B>
          </>
        }
      />
    );
  if (phase === 'pending' || phase === 'sync' || phase === 'unknown')
    return (
      <Notice
        icon={phase === 'sync' ? <Busy /> : <RiTimeLine />}
        heading={phase === 'unknown' ? '正在核对付款结果' : '已付款，正在同步权益'}
        body={phase === 'unknown' ? '请勿重复支付。' : '草稿已保留，确认可用后再继续。'}
        action={
          phase !== 'sync' && (
            <B className="j-solid" onClick={verify} act="verify">
              {phase === 'unknown' ? '查询订单' : '重新检查'}
            </B>
          )
        }
      />
    );
  if (j.hidden || phase === 'result') return null;
  const dismiss = () => {
    patch({ hidden: true });
    if (j.pattern === 'away') say('可从任务记录找回');
  };
  if (phase === 'ready' && order) {
    if (j.pattern === 'dialog' || j.pattern === 'away') return null;
    const [h, v] = activated(scene, j.draft, order);
    return (
      <Notice
        tone="good activated"
        icon={<RiCheckboxCircleFill size={20} />}
        heading={h}
        body={
          order.kind === 'topup' || order.kind === 'use'
            ? v
            : scene === 'annual'
              ? v
              : scene === 'text'
                ? v
                : order.kind === 'trial'
                  ? v
                  : order.days && j.draft.model === 0
                    ? '当前规格可无限用 ' + order.days + ' 天'
                    : v
        }
        close={dismiss}
        action={
          <B
            act="notice-detail"
            className="j-notice-link"
            onClick={() => overlay(order.kind === 'subscribe' || order.kind === 'topup' ? 'bill' : 'usage')}
          >
            {order.kind === 'subscribe' || order.kind === 'topup' ? '查看订单' : '查看用量'}
            <RiArrowRightSLine size={15} />
          </B>
        }
      />
    );
  }
  if (scene === 'browse') return null;
  const low = ['once', 'ultra', 'often'].includes(scene),
    warn = scene === 'wallet' || scene === 'expiry';
  return (
    <Notice
      tone={warn ? 'warn' : scene === 'annual' ? 'annual' : low ? 'low' : 'plan'}
      icon={
        scene === 'trial' ? (
          <RiFlashlightLine size={19} />
        ) : warn || low ? (
          <RiWallet3Line size={19} />
        ) : scene === 'annual' ? (
          <RiTimeLine size={19} />
        ) : scene === 'member' ? (
          <RiGroupLine size={19} />
        ) : (
          <RiLockLine size={18} />
        )
      }
      heading={title}
      body={sub}
      action={
        <>
          {(low || ['text', 'trial'].includes(scene)) && (
            <B className="j-notice-link secondary" act="alternative" onClick={() => secondAction(a)}>
              {secondary}
            </B>
          )}
          <B
            className={warn || scene === 'annual' ? 'j-notice-link' : 'j-commercial'}
            act="offer"
            onClick={() => firstAction(a)}
          >
            {primary}
            {(scene === 'annual' || warn) && <RiArrowRightSLine size={15} />}
          </B>
        </>
      }
      close={
        warn
          ? undefined
          : () => {
              if (scene === 'annual') secondAction(a);
              else dismiss();
            }
      }
    />
  );
}
export function Receipt() {
  const { j, overlay, view } = useJ();
  const c = quote(j.scene, j.draft, j.order);
  const writing = c.source === 'Coding Plan 共享额度';
  const spent = writing
    ? '本次共 3 次模型调用'
    : c.free
      ? c.source + ' · 未扣钱包'
      : c.gift > 0 && c.wallet > 0
        ? `赠送 ${fmtCents(c.gift)} · 钱包 ${fmtCents(c.wallet)}`
        : c.source + ' · 已用 ' + fmtCents(c.total);
  const remaining = writing
    ? '共享额度剩余 99%'
    : c.free
      ? j.order?.kind === 'trial'
        ? '本次使用 Lite 试用'
        : '活动规格内不扣赠送额度'
      : c.wallet > 0
        ? '钱包剩余 ' + fmtCents(c.walletBefore - c.wallet)
        : '赠送剩余 ' + fmtCents(c.giftBefore - c.gift);
  return (
    <div className="j-receipt">
      <B className="j-proof" act="receipt" onClick={() => overlay('usage')}>
        <RiCheckboxCircleFill className="j-good" size={19} />
        <span>
          <b>{spent}</b>
          <small>
            {j.pattern === 'auto' ? '按授权提交 1 次 · ' : ''}
            {remaining}
          </small>
        </span>
        <em>用量明细</em>
        <RiArrowRightSLine size={16} />
      </B>
      <div className="j-post-controls">
        <B className="j-soft" act="save" onClick={() => view('assets')}>
          <RiFolder3Line size={17} />
          在资产库查看
        </B>
        <B className="j-soft" act="revise" onClick={() => overlay('keep')}>
          <RiPencilLine size={17} />
          继续编辑
        </B>
      </div>
    </div>
  );
}
function EmptyHome() {
  const { j, pay, overlay } = useJ();
  const ok = isOrderActive(j),
    p = planName(actualTier(j));
  return (
    <div className="j-other j-browse">
      <img src={identity.mark} alt="" />
      <h2>{ok ? p + ' 已生效' : '今天，想创作什么？'}</h2>
      <p>
        {ok
          ? actualTier(j) === 0
            ? '可以开始写文案或代码了。'
            : '可以开始写文案、制作图片和视频了。'
          : '从一个想法开始，或者先了解各档套餐。'}
      </p>
      {ok ? (
        <div className="j-hstack">
          <B onClick={() => overlay('bill')} className="j-soft">
            查看订单
          </B>
          <B act="start-new" onClick={() => overlay('keep')} className="j-solid">
            <RiAddLine size={17} />
            开始创作
          </B>
        </div>
      ) : (
        <B className="j-solid" act="offer" onClick={() => pay(false)}>
          查看定价
          <RiArrowRightLine />
        </B>
      )}
    </div>
  );
}
function Records() {
  const { j, restore, download, pane, overlay, patch } = useJ();
  const task = pane === 'history',
    away = j.pattern === 'away',
    result = isDone(j);
  const text = j.scene === 'text',
    browse = j.scene === 'browse';
  return (
    <section className="j-records">
      <h2>{task ? '最近任务' : '项目素材'}</h2>
      {!browse && (
        <B className="j-history-row" onClick={restore} act="history-resume">
          {text ? (
            <span className="j-doc">
              <RiFileTextLine size={23} />
            </span>
          ) : (
            <img src={result ? dawn : day} alt="" />
          )}
          <span>
            <b>{project(j)}</b>
            <small>
              {modelNames[j.draft.model]}　·　{statusLabel(j)}
            </small>
          </span>
          <strong>
            {result ? '查看作品' : j.phase === 'ready' ? '继续创作' : '查看任务'} <RiArrowRightSLine />
          </strong>
        </B>
      )}
      {browse && (
        <B className="j-soft" onClick={restore}>
          回到创作首页
        </B>
      )}
      {j.nextDraft && (
        <B act="draft-record" className="j-history-row j-draft-record" onClick={() => overlay('keep')}>
          <span className="j-doc">
            <RiPencilLine size={20} />
          </span>
          <span>
            <b>下一版草稿</b>
            <small>{j.nextDraft}</small>
          </span>
          <strong>
            继续编辑
            <RiArrowRightSLine />
          </strong>
        </B>
      )}
      <div className="j-gallery-title">
        <h3>{task ? '项目参考图' : '图片'}</h3>
      </div>
      <div className="j-gallery">
        <B onClick={() => download('day')} act="save-day">
          <img src={day} alt="" />
          <span>
            纸船启航 · 分镜
            <RiDownload2Line />
          </span>
        </B>
        {result && !text && (
          <B act="save-dawn" onClick={() => download('dawn')}>
            <img src={dawn} alt="" />
            <span>
              潮汐来信 · 封面
              <RiDownload2Line />
            </span>
          </B>
        )}
        {result && text && (
          <B onClick={() => download('text')} act="save-copy">
            <div className="j-doc-art">
              <RiFileTextLine size={48} />
            </div>
            <span>
              第一章 · 开场白
              <RiDownload2Line />
            </span>
          </B>
        )}
      </div>
      {away && j.phase === 'sync' && (
        <aside className="j-notification">
          <div className="j-line">
            <span>
              <Busy />
              已付款，正在同步权益
            </span>
          </div>
        </aside>
      )}
      {away && !j.hidden && j.phase === 'ready' && j.order && (
        <aside className="j-notification">
          <div className="j-line">
            <span>
              <RiCheckboxCircleFill size={17} className="j-good" />
              {activated(j.scene, j.draft, j.order)[0]}
            </span>
            <I label="关闭提醒" act="dismiss-away" onClick={() => patch({ hidden: true })} icon={<RiCloseLine />} />
          </div>
          <Mini draft={j.draft} />
          <B className="j-solid j-wide" act="restore" onClick={restore}>
            回到原任务
            <RiArrowRightLine />
          </B>
        </aside>
      )}
    </section>
  );
}
export function Studio() {
  const a = useJ(),
    { j, pane, overlay, verify, dark, show } = a;
  const blank = j.phase === 'mismatch',
    browse = j.scene === 'browse',
    annual = j.scene === 'annual';
  const final = j.phase === 'result',
    inactive = show !== 'none';
  return (
    <div className="j-studio" data-motion-ui="" data-theme={dark ? 'dark' : 'paper'}>
      <div className="j-studio-layout" inert={inactive || j.phase === 'payment' || undefined}>
        {!a.embedded && <SideNav />}
        <section className="j-work">
          <WorkHeader />
          {blank ? (
            <div className="j-other">
              <RiGroupLine size={38} />
              <h2>订单属于「我的工作空间」</h2>
              <p>这里是云杉工作室。请先切回付款空间，再继续原任务。</p>
              <B className="j-solid" act="verify" onClick={verify}>
                切回付款空间
                <RiArrowRightLine />
              </B>
            </div>
          ) : pane !== 'task' ? (
            <Records />
          ) : browse ? (
            <EmptyHome />
          ) : (
            <>
              <Canvas />
              <div className={'j-lower' + (final ? ' j-result' : '')}>
                {j.cancelled && (
                  <div className="j-cancelled">
                    <RiCheckLine />
                    未付款，草稿已保留
                  </div>
                )}
                {annual ? (
                  <div className="j-delivered">
                    <NoticeSlot />
                    {isOrderActive(j) && j.order && (
                      <B className="j-proof" act="annual-proof" onClick={() => overlay('bill')}>
                        <RiBankCardLine size={19} />
                        <span>
                          <b>
                            {planName(j.order.tier)} · {j.order.year ? '年付' : '月付'}
                          </b>
                          <small>
                            下次续费 {formatMoney(j.order.renewal)} / {j.order.year ? '年' : '月'}
                          </small>
                        </span>
                        <em>查看账单</em>
                        <RiArrowRightSLine />
                      </B>
                    )}
                  </div>
                ) : final ? (
                  <Receipt />
                ) : (
                  <>
                    <NoticeSlot />
                    <Composer />
                  </>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
