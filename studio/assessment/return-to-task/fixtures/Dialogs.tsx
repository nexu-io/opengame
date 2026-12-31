import { useState, useRef } from 'react';
import { Slider } from 'open-design-ui/slider';
import {
  RiArrowRightLine,
  RiArrowRightSLine,
  RiFileCopyLine,
  RiCheckboxCircleFill,
  RiCheckLine,
  RiDownload2Line,
  RiSparklingFill,
} from 'open-design-ui/icons';
import { B, Panel, Hint, L, Mini, day, dawn, useJ } from './ui';
import {
  activated,
  annual,
  compareCosts,
  fmtCents,
  formatMoney,
  imageSize,
  modelNames,
  planName,
  quote,
  scenes,
  spaceName,
  type Job,
  type Draft,
} from './model';
import { Art, firstAction, preDetails, secondAction } from './Studio';

function Gate() {
  const a = useJ(),
    { j, clear } = a;
  const [title, sub, primary, alternative] = preDetails(j),
    low = ['once', 'ultra', 'often'].includes(j.scene);
  return (
    <Panel title={title} cls="j-gate" close={clear}>
      <p className="j-gray">{sub}</p>
      <Mini draft={j.draft} />
      <div className="j-detail-lines">
        {low ? (
          <>
            <L k="会员赠送额度" v="$0.00" />
            <L k="API 钱包" v="$0.00" />
            <L k="下次恢复" v="3 天后" />
          </>
        ) : (
          <>
            <L k="当前套餐" v={planName(scenes[j.scene].started)} />
            <L
              k={j.scene === 'unlock' ? '剩余订期抵扣' : '适用套餐'}
              v={j.scene === 'unlock' ? '− $5（模拟）' : j.scene === 'text' ? 'Go 起' : 'Go Plus 起'}
            />
          </>
        )}
      </div>
      <div className="j-actions">
        <B className="j-soft" act="gate-alt" onClick={() => secondAction(a)}>
          {alternative}
        </B>
        <B className="j-solid" act="gate-go" onClick={() => firstAction(a)}>
          {primary}
          <RiArrowRightLine size={16} />
        </B>
      </div>
      {low && <Hint>文字模型的共享额度不能抵扣这次生图。</Hint>}
    </Panel>
  );
}
function Resume() {
  const { j, clear, run } = useJ();
  if (!j.order) return null;
  const [h] = activated(j.scene, j.draft, j.order),
    c = quote(j.scene, j.draft, j.order);
  return (
    <Panel
      cls="j-continue"
      title={
        <>
          <RiCheckboxCircleFill className="j-good" size={21} />
          {h}
        </>
      }
    >
      <h3>继续刚才的{j.scene === 'text' ? '文案' : '封面'}？</h3>
      <Mini draft={j.draft} />
      <p className="j-brief">{j.draft.prompt}</p>
      <div className="j-detail-lines">
        <L k="本次使用" v={c.source} />
        {!c.free && <L k="预计消耗" v={fmtCents(c.total)} />}
      </div>
      <div className="j-actions">
        <B className="j-soft" act="return-edit" onClick={clear}>
          先改一改
        </B>
        <B className="j-solid" act="resume-generate" onClick={run} disabled={!j.draft.prompt.trim()}>
          <RiSparklingFill size={16} />
          {j.scene === 'text' ? '继续写作' : `生成 ${j.draft.count} 张`}
        </B>
      </div>
    </Panel>
  );
}
function CostLines({ j, done }: { j: Job; done: boolean }) {
  const c = quote(j.scene, j.draft, j.order);
  const writing = c.source === 'Coding Plan 共享额度';
  const active = j.phase === 'failed' ? '已确认未扣费' : done ? '实际消耗' : '预计消耗';
  const debit = (value: number) => (j.phase === 'failed' ? '$0.00' : fmtCents(value));
  return (
    <>
      <div className="j-detail-lines">
        <L k="计费空间" v={spaceName(j.scene)} />
        <L k="扣费来源" v={c.source} />
        {writing ? (
          <>
            <L k={done ? '模型调用' : '模型计量'} v={done ? '3 次' : '按实际调用扣减'} />
            <L k="7 天共享额度" v={done ? '剩余 99%' : '剩余 100%'} />
            {j.order?.tier === 0 && <L k="5 小时窗口" v={done ? '剩余 96%' : '剩余 100%'} />}
          </>
        ) : c.free ? (
          <>
            <L k="会员赠送与 API 钱包" v="$0.00" />
            <L
              k="适用范围"
              v={
                j.order?.kind === 'trial' ? 'Lite · 1 张' : `${j.order?.days} 天内${j.draft.model === 3 ? '' : ' · 1K'}`
              }
            />
          </>
        ) : (
          <>
            {c.gift > 0 && <L k="会员赠送额度" v={debit(c.gift)} />}
            {c.wallet > 0 && <L k="API 钱包" v={debit(c.wallet)} />}
            <L bold k={active} v={debit(c.total)} />
          </>
        )}
      </div>
      {!c.free && done && (
        <div className="j-balance-delta">
          {c.gift > 0 && (
            <L
              k="赠送余额"
              v={
                <>
                  {fmtCents(c.giftBefore)}
                  <RiArrowRightLine />
                  {fmtCents(c.giftBefore - c.gift)}
                </>
              }
            />
          )}
          {c.wallet > 0 && (
            <L
              k="钱包余额"
              v={
                <>
                  {fmtCents(c.walletBefore)}
                  <RiArrowRightLine />
                  {fmtCents(c.walletBefore - c.wallet)}
                </>
              }
            />
          )}
        </div>
      )}
      {c.wallet > 0 && <Hint>自动充值未开启。继续生成仍会消耗已有钱包余额。</Hint>}
    </>
  );
}
function Usage() {
  const { j, clear, overlay, run } = useJ(),
    done = j.phase === 'result',
    wallet = quote(j.scene, j.draft, j.order).wallet > 0;
  const inWork = j.phase === 'working',
    failed = j.phase === 'failed';
  return (
    <Panel
      title={done ? '本次用量' : failed ? '任务记录' : inWork ? '正在生成' : wallet ? '确认钱包扣费' : '本次预计用量'}
    >
      <Mini draft={j.draft} image={done ? dawn : day} />
      {failed && <p className="j-emphasis">已核对记录，生成未完成，不扣额度。</p>}
      {inWork && <p className="j-emphasis">已提交 1 个任务，无需重复操作。</p>}
      <CostLines j={j} done={done} />
      <div className="j-actions">
        {j.order?.kind === 'subscribe' || j.order?.kind === 'topup' ? (
          <B className="j-soft" act="usage-bill" onClick={() => overlay('bill')}>
            查看订单
          </B>
        ) : (
          <B className="j-soft" onClick={clear}>
            返回
          </B>
        )}
        {done || inWork ? (
          <B className="j-solid" onClick={clear}>
            回到{done ? '作品' : '任务'}
          </B>
        ) : (
          <B className="j-solid" disabled={!j.draft.prompt.trim()} act="usage-run" onClick={run}>
            {failed ? '重试' : j.scene === 'text' ? '继续写作' : wallet ? '确认并生成' : '继续生成'}
          </B>
        )}
      </div>
    </Panel>
  );
}
function Bill() {
  const { j, overlay, clear } = useJ(),
    o = j.order;
  if (!o) return null;
  const top = o.kind === 'topup',
    active = !['sync', 'pending', 'unknown', 'mismatch'].includes(j.phase);
  return (
    <Panel title={top ? '充值记录' : '订阅订单'}>
      <div className="j-order-title">
        <div>
          <span>{top ? 'API 钱包' : planName(o.tier) + ' · ' + (o.year ? '年付' : '月付')}</span>
          <b>{formatMoney(o.due)}</b>
        </div>
        <span className="j-good">
          <RiCheckboxCircleFill />
          {active ? (top ? '已到账' : '已生效') : '确认中'}
        </span>
      </div>
      <div className="j-detail-lines">
        <L k="付款空间" v={spaceName(j.scene)} />
        <L k="订单号" v="DEMO-1229-06" />
        {top ? (
          <>
            <L k="一次性充值" v={formatMoney(o.due)} />
            {o.deposit > o.due && <L k="活动赠金" v={formatMoney(o.deposit - o.due)} />}
            <L bold k="本次到账" v={formatMoney(o.deposit)} />
            <L k="自动充值" v="未开启" />
          </>
        ) : (
          <>
            <L k={o.year ? '首年订阅价格' : '本期订阅价格'} v={formatMoney(o.due + o.credit)} />
            {o.credit > 0 && <L k="原套餐剩余天数抵扣" v={'− ' + formatMoney(o.credit)} />}
            <L bold k="本次实付" v={formatMoney(o.due)} />
            <L k="下次自动续费" v={formatMoney(o.renewal) + ' / ' + (o.year ? '年' : '月')} />
            {o.gift > 0 && <L k="每月赠送额度" v={formatMoney(o.gift)} />}
            {o.days > 0 && <L k="指定模型限期无限用" v={o.days + ' 天'} />}
          </>
        )}
      </div>
      {o.credit > 0 && <Hint>已按新周期发放额度，原套餐余量不叠加，钱包余额保留。</Hint>}
      <div className="j-actions">
        <B className="j-soft" onClick={() => overlay('account')}>
          套餐与余额
        </B>
        <B className="j-solid" onClick={clear}>
          回到{j.phase === 'result' || j.scene === 'annual' ? '作品' : '创作'}
        </B>
      </div>
    </Panel>
  );
}
function Account() {
  const { j, overlay, clear, pay } = useJ(),
    ok = !['sync', 'pending', 'unknown', 'mismatch'].includes(j.phase);
  const o = ok ? j.order : null,
    tier = o?.tier ?? scenes[j.scene].started,
    sub = o?.kind === 'subscribe',
    member = j.scene === 'member';
  const c = quote(j.scene, j.draft, o),
    done = j.done > 0,
    w = c.walletBefore - (done ? c.wallet : 0),
    g = c.giftBefore - (done ? c.gift : 0);
  const writing = c.source === 'Coding Plan 共享额度';
  return (
    <Panel title={member ? '团队用量' : '套餐与余额'}>
      <div className="j-subtitle">
        <div>
          <span>{spaceName(j.scene)}</span>
          <h3>
            {planName(tier)}
            {tier >= 0 ? (o?.year ? ' · 年付' : ' · 月付') : ''}
          </h3>
        </div>
        <span className="j-level">{member ? '成员' : '所有者'}</span>
      </div>
      {tier >= 0 && (
        <div className="j-quota">
          <div>
            <span>Coding Plan 共享额度</span>
            <b>7 天剩余 {sub || o?.kind === 'owner' ? (writing && done ? 99 : 100) : 65}%</b>
          </div>
          <div className="j-track">
            <i style={{ width: (sub || o?.kind === 'owner' ? (writing && done ? 99 : 100) : 65) + '%' }} />
          </div>
          <small>{sub ? '7 天后重置' : '3 天后重置'} · 仅用于支持的文字与代码模型</small>
          {tier === 0 && <L k="5 小时窗口" v={'剩余 ' + (sub ? (done ? 96 : 100) : 70) + '%'} />}
        </div>
      )}
      <div className="j-detail-lines">
        {tier > 0 && <L k="会员赠送额度" v={fmtCents(g)} />}
        {!member && (
          <>
            <L k="API 钱包" v={fmtCents(w)} />
            <L k="自动充值" v="未开启" />
          </>
        )}
        {sub && o.days > 0 && <L k="指定模型无限用" v={o.days + ' 天'} />}
        {!member && sub && <L k="下次续费" v={formatMoney(o.renewal) + ' / ' + (o.year ? '年' : '月')} />}
        {j.scene === 'trial' && tier < 0 && <L k="Lite 试用" v={done ? '已使用' : '当前可用'} />}
      </div>
      {member && <Hint>只有空间所有者可以管理订阅。成员可以查看用量。</Hint>}
      <div className="j-actions">
        {!member && j.phase === 'before' && j.scene === 'often' && (
          <B className="j-soft" onClick={() => overlay('spent')}>
            比较月均支出
          </B>
        )}
        {(sub || o?.kind === 'topup') && !member && (
          <B className="j-soft" act="account-bill" onClick={() => overlay('bill')}>
            查看订单
          </B>
        )}
        {done && j.scene !== 'annual' && j.scene !== 'browse' && (
          <B className="j-solid" onClick={() => overlay('usage')}>
            本次用量
          </B>
        )}
        {!done && j.phase === 'before' && !member && !['wallet', 'expiry'].includes(j.scene) && (
          <B className="j-solid" onClick={() => pay(['once', 'ultra'].includes(j.scene))}>
            {['once', 'ultra'].includes(j.scene) ? '单次充值' : '查看套餐'}
          </B>
        )}
        {!done && (member || j.phase !== 'before' || ['wallet', 'expiry'].includes(j.scene)) && (
          <B className="j-solid" onClick={clear}>
            回到创作
          </B>
        )}
      </div>
    </Panel>
  );
}
function CopyRequest() {
  const { j, clear, say } = useJ();
  const [copied, setCopied] = useState(false),
    ref = useRef<HTMLParagraphElement>(null);
  const text = `「海岛创意组」当前为 Go。制作封面需要 ${modelNames[j.draft.model]} · ${imageSize(j.draft.model)}，请确认是否可以升级至 Go Plus。`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      say('已复制，未发送给任何人');
    } catch {
      if (ref.current) {
        const selection = window.getSelection(),
          range = document.createRange();
        range.selectNodeContents(ref.current);
        selection?.removeAllRanges();
        selection?.addRange(range);
        let ok = false;
        try {
          ok = document.execCommand('copy');
        } catch {
          say('请手动复制选中的文字');
          return;
        }
        if (ok) {
          setCopied(true);
          say('已复制');
        } else say('请手动复制选中的文字');
      }
    }
  }
  return (
    <Panel title="请空间所有者处理">
      <p className="j-gray">只有所有者可以更改订阅。复制下面的需求即可。</p>
      <p className="j-request" ref={ref}>
        {text}
      </p>
      <Hint>不会附带你的参考图或提示词。</Hint>
      <div className="j-actions">
        <B className="j-soft" onClick={clear}>
          留在草稿
        </B>
        <B className="j-solid" act="copy" onClick={() => void copy()}>
          {copied ? <RiCheckLine /> : <RiFileCopyLine />}
          {copied ? '已复制' : '复制申请'}
        </B>
      </div>
    </Panel>
  );
}
function CostBar({ name, price, maximum, best }: { name: string; price: number; maximum: number; best: boolean }) {
  return (
    <div className={'j-cost-row' + (best ? ' is-better' : '')}>
      <b>{name}</b>
      <div>
        <i style={{ width: (price / maximum) * 100 + '%' }} />
      </div>
      <strong>{formatMoney(price)}</strong>
    </div>
  );
}
function SpendCompare() {
  const { pay } = useJ();
  const history = compareCosts(88, 92);
  const [extra, setExtra] = useState(history.avg);
  const { costPlus, costPro, saving, recommend } = compareCosts(extra, extra);
  const max = Math.max(costPlus, costPro);
  return (
    <Panel title="继续按量，还是升至 Pro？" cls="j-spend">
      <p className="j-gray">近两个月按量用了 $88 和 $92，平均每月 $90。</p>
      <div className="j-cost-main">
        <span>
          {saving === 0 ? '按你预计的用量' : recommend ? '升级 Pro，每月预计少付' : '保留 Plus，每月预计少付'}
        </span>
        <strong>{saving === 0 ? '两档持平' : formatMoney(Math.abs(saving))}</strong>
        <CostBar name="Go Plus" price={costPlus} maximum={max} best={saving < 0} />
        <CostBar name="Go Pro" price={costPro} maximum={max} best={recommend} />
        <div className="j-control-line">
          <span>预计每月额外用量</span>
          <b>{formatMoney(extra)}</b>
        </div>
        <div className="j-cost-slider" data-do="spend-slider">
          <Slider
            label="预计每月额外用量（美元）"
            min={0}
            max={160}
            step={5}
            value={extra}
            onPreview={setExtra}
            onCommit={setExtra}
          />
        </div>
        <div className="j-scale">
          <span>$0</span>
          <B act="reset-avg" onClick={() => setExtra(history.avg)}>
            近两期均值 $90
          </B>
          <span>$160</span>
        </div>
      </div>
      <div className="j-detail-lines">
        <L k="Plus 月费 + 按量" v={'$20 + ' + formatMoney(extra)} />
        <L k="Pro 月费 + 按量" v={'$100 + ' + formatMoney(costPro - 100)} />
      </div>
      <Hint>假设已用完 Plus 赠送的 $20。相同用量在 Pro 先抵 $120，超出部分按量付费。充值金额不算用量。</Hint>
      <div className="j-actions">
        {recommend ? (
          <>
            <B className="j-soft" act="spent-charge" onClick={() => pay(true)}>
              只充这一次
            </B>
            <B className="j-solid" act="spent-upgrade" onClick={() => pay(false)}>
              查看升档差价
              <RiArrowRightLine />
            </B>
          </>
        ) : (
          <>
            <B className="j-soft" act="spent-options" onClick={() => pay(false)}>
              看全部套餐
            </B>
            <B className="j-solid" act="spent-charge" onClick={() => pay(true)}>
              保留 Plus，单次充值
            </B>
          </>
        )}
      </div>
    </Panel>
  );
}
function AnnualCompare() {
  const a = useJ();
  const [months, setMonths] = useState(12);
  const monthly = months * 20,
    yearly = annual[1],
    delta = monthly - yearly,
    max = Math.max(monthly, yearly);
  const later = () => secondAction(a);
  return (
    <Panel title="还会用几个月？" cls="j-spend">
      <p className="j-gray">Go Plus 同档比较。预计用满 9 个月，首年选年付更省。</p>
      <div className="j-cost-main">
        <span>{delta > 0 ? '首年选年付，预计节省' : '按预计时长，保留月付更省'}</span>
        <strong>{formatMoney(Math.abs(delta))}</strong>
        <CostBar name="按月付" price={monthly} maximum={max} best={delta < 0} />
        <CostBar name="首年付清" price={yearly} maximum={max} best={delta > 0} />
        <div className="j-control-line">
          <span>预计使用时长</span>
          <b>{months} 个月</b>
        </div>
        <div className="j-cost-slider" data-do="months-slider">
          <Slider
            label="预计使用时长（月）"
            min={1}
            max={12}
            step={1}
            value={months}
            onPreview={setMonths}
            onCommit={setMonths}
          />
        </div>
        <div className="j-scale">
          <span>1 个月</span>
          <B act="threshold" onClick={() => setMonths(9)}>
            从第 9 个月起更省
          </B>
          <span>12 个月</span>
        </div>
      </div>
      <div className="j-detail-lines">
        <L k={'标准月付 $20 × ' + months + ' 个月'} v={formatMoney(monthly)} />
        <L k="年付首年 / 次年续费" v="$168 / $240" />
        <L k="当前订阅剩余天数抵扣" v="− $10（模拟）" />
        <L bold k="现在转年付，一次付清" v="$158" />
      </div>
      <Hint>按新周期重新发放额度，原订阅余量不叠加，钱包保留。节省金额按订阅价比较，已付部分不重复计算。</Hint>
      <div className="j-actions">
        <B className={delta > 0 ? 'j-soft' : 'j-solid'} act="keep-monthly" onClick={later}>
          保留月付
        </B>
        <B className={delta > 0 ? 'j-solid' : 'j-soft'} act="annual-see" onClick={() => a.pay(false)}>
          {delta > 0 ? '查看年付方案' : '看全部套餐'}
          <RiArrowRightLine />
        </B>
      </div>
    </Panel>
  );
}

function Keep() {
  const { j, clear, patch, say, view } = useJ(),
    browse = j.scene === 'browse';
  const [draft, setDraft] = useState(j.nextDraft || (browse ? '' : j.draft.prompt));
  const isText = j.draft.model === 3 || (browse && j.order?.tier === 0);
  const save = () => {
    patch({ nextDraft: draft });
    view('history');
    say('草稿已保留，不扣额度');
  };
  return (
    <Panel title={browse ? '起草新任务' : '下一版想改哪里？'}>
      {!browse && !isText && <Mini draft={j.draft} image={dawn} />}
      <textarea
        className="j-big-text"
        aria-label="下一版描述"
        autoFocus
        placeholder={isText ? '写下你的想法…' : '描述一张想做的图…'}
        value={draft}
        maxLength={2000}
        onChange={(e) => setDraft(e.target.value)}
      />
      <Hint>这里可以记录下一版想法。演示只生成预设的首个任务。</Hint>
      <div className="j-actions">
        <B className="j-soft" onClick={clear}>
          取消
        </B>
        <B className="j-solid" act="save-draft" disabled={!draft.trim()} onClick={save}>
          保留草稿
        </B>
      </div>
    </Panel>
  );
}
function DraftVersion() {
  const { j, patch, clear } = useJ();
  const choose = (d: Draft) => {
    patch({
      phase: 'ready',
      draft: { ...d },
      pattern: 'inline',
      hidden: false,
      order: j.order ? { ...j.order, auto: false } : j.order,
    });
    clear();
  };
  return (
    <Panel title="用哪一份草稿继续？">
      <p className="j-gray">草稿已变更。两份都没有提交，不会自动扣额度。</p>
      <div className="j-versions">
        {(
          [
            ['当前修改', j.draft],
            ['付款前的版本', j.snapshot!],
          ] as const
        ).map(([title, d], i) => (
          <B key={title} className="j-version" act={i ? 'old' : 'new'} onClick={() => choose(d)}>
            <b>
              {title}
              <RiArrowRightSLine />
            </b>
            <p>{d.prompt}</p>
            <small>
              {modelNames[d.model]} · {d.ratio} · {d.count} 张
            </small>
          </B>
        ))}
      </div>
    </Panel>
  );
}
export function ProductDialogs() {
  const { j, show, clear, overlay, download, edit, say, onTransfer, onExit } = useJ();
  if (show === 'gate') return <Gate />;
  if (show === 'resume') return <Resume />;
  if (show === 'copy') return <CopyRequest />;
  if (show === 'spent') return <SpendCompare />;
  if (show === 'annual') return <AnnualCompare />;
  if (show === 'usage') return <Usage />;
  if (show === 'bill') return <Bill />;
  if (show === 'account') return <Account />;
  if (show === 'keep') return <Keep />;
  if (show === 'draft') return <DraftVersion />;
  if (show === 'transfer')
    return (
      <Panel title="把描述带回图片工作台？">
        <p className="j-gray">原有描述会保留，只追加新内容。返回后由你决定是否生成。</p>
        <p className="j-brief">{j.nextDraft || j.draft.prompt}</p>
        <div className="j-actions">
          <B className="j-soft" act="exit-preview" onClick={onExit}>
            直接退出
          </B>
          <B className="j-solid" act="transfer-draft" onClick={() => onTransfer?.(j.nextDraft || j.draft.prompt)}>
            带回描述
          </B>
        </div>
      </Panel>
    );
  if (show === 'choose')
    return (
      <Panel title="参考图">
        <div className="j-asset-pick">
          <img src={day} alt="潮汐来信原图" />
          <div>
            <b>潮汐来信 · 原图</b>
            <small>分镜首帧 · 9:16</small>
          </div>
          {j.draft.ref && <RiCheckboxCircleFill className="j-good" size={20} />}
        </div>
        <p className="j-gray">
          {j.scene === 'trial'
            ? '这份 Lite 试用仅支持文字生成。添加参考图后需重新选用支持的套餐。'
            : '图片随原稿保留。移除引用不会删除项目素材。'}
        </p>
        <div className="j-actions">
          <B className="j-soft" onClick={clear}>
            取消
          </B>
          <B
            className="j-solid"
            act="ref-change"
            onClick={() => {
              edit({ ref: !j.draft.ref });
              clear();
              say(j.draft.ref ? '已移除引用' : '已添加参考图');
            }}
          >
            {j.draft.ref ? '移除引用' : '添加为参考图'}
          </B>
        </div>
      </Panel>
    );
  if (show === 'zoom' || show === 'compare') {
    const result = j.phase === 'result' || j.scene === 'annual';
    return (
      <Panel
        title={show === 'compare' ? '拖动分界线，对比改稿前后' : result ? '潮汐来信 · 晨光' : '潮汐来信 · 原图'}
        cls="j-photo"
      >
        <div className="j-viewer">
          <Art
            compare={show === 'compare'}
            result={result}
            big
            index={j.take}
            ratio={result ? j.draft.ratio : '9:16'}
          />
        </div>
        <div className="j-detail-bottom">
          <span>{result ? modelNames[j.draft.model] + '  ·  ' + j.draft.ratio + '  ·  ' + imageSize(j.draft.model) : 'Seedream 5.5  ·  9:16  ·  2K'}</span>
          <div className="j-hstack">
            {result && (
              <B className="j-soft" act="zoom-compare" onClick={() => overlay(show === 'compare' ? 'zoom' : 'compare')}>
                {show === 'compare' ? '只看结果' : '对比原图'}
              </B>
            )}
            <B className="j-solid" act="photo-save" onClick={() => download(result ? 'dawn' : 'day')}>
              <RiDownload2Line />
              下载
            </B>
          </div>
        </div>
      </Panel>
    );
  }
  return null;
}
