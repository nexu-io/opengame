import { safeLocalStorage, safeSessionStorage } from '../../../src/utils/safeStorage';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Context, Toast, day, dawn, type Journey as JourneyAPI, type Pane, type Pop, type Screen } from './ui';
import {
  acceptOrder,
  authorize,
  canAuto,
  canOfferAuto,
  canPay,
  canTopup,
  confirm,
  existing,
  finish,
  isScene,
  seedream,
  patternList,
  preview,
  quote,
  sampleOrder,
  scenes,
  spaceName,
  stageOf,
  start,
  submit,
  type Draft,
  type Job,
  type Pattern,
  type Phase,
  type Scene,
  type Stage,
  type Purchase,
} from './model';
import { Studio, story } from './Studio';
import { ProductDialogs } from './Dialogs';
import { ReviewDialogs, ReviewTop, Rail } from './ReviewRail';
import checkout from './checkout.html?raw';

const keyFor = (id: Scene) => 'od-return-notes:v1:' + id;
function localNote(id: Scene) {
  try {
    return safeLocalStorage()?.getItem(keyFor(id)) ?? '';
  } catch {
    console.warn('Review notes unavailable.');
    return '';
  }
}
const sessionKey = () => 'od-return-demo:1.0:' + location.pathname + location.search;
const phases: Phase[] = [
  'before',
  'payment',
  'sync',
  'pending',
  'unknown',
  'mismatch',
  'ready',
  'working',
  'result',
  'failed',
  'deferred',
  'updated',
];
const validDraft = (d: Draft, id: Scene) =>
  !!d &&
  typeof d.prompt === 'string' &&
  d.prompt.length <= 2000 &&
  [1, 2].includes(d.count) &&
  typeof d.ref === 'boolean' &&
  ['16:9', '4:3', '1:1'].includes(d.ratio) &&
  (id === 'text'
    ? d.model === 3
    : d.model === 0 || d.model === 1 || d.model === seedream || (d.model === 2 && id === 'trial'));
function restoreSaved() {
  // Retain a mock draft on tab reload. Never read a real account, project, or billing record.
  try {
    if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type !== 'reload')
      return;
    const stored: Job = JSON.parse(safeSessionStorage()?.getItem(sessionKey()) ?? 'null');
    if (
      !stored ||
      !isScene(stored.scene) ||
      !phases.includes(stored.phase) ||
      !patternList.includes(stored.pattern) ||
      !validDraft(stored.draft, stored.scene)
    )
      return;
    if (stored.snapshot && !validDraft(stored.snapshot, stored.scene)) return;
    if (stored.phase === 'updated' && !stored.snapshot) return;
    if (
      !['before', 'deferred', 'payment'].includes(stored.phase) &&
      (!stored.order || typeof stored.order.tier !== 'number')
    )
      return;
    if (stored.pattern === 'dialog') stored.pattern = 'inline';
    return stored;
  } catch {
    console.warn('Ignoring an unreadable assessment draft.');
    return;
  }
}
function initial(embedded: boolean) {
  const q = new URLSearchParams(location.search);
  const scene = q.get('scene'),
    id = isScene(scene) ? scene : 'first',
    stage = q.get('step'),
    mode = q.get('mode') as Pattern;
  const stageName =
    stage === 'pre' || stage === 'return' || stage === 'post' || stage === 'pay'
      ? stage
      : 'pre';
  const candidate = canPay(id) || stageName !== 'pay' ? stageName : 'pre';
  return (
    (!embedded && restoreSaved()) ||
    preview(id, candidate, patternList.includes(mode) && !(mode === 'auto' && !canAuto(id)) ? mode : 'inline')
  );
}
const validScreen = (j: Job): Screen => (j.phase === 'ready' && j.pattern === 'dialog' ? 'resume' : 'none');
const pageOf = (j: Job): Pane => (['ready', 'sync'].includes(j.phase) && j.pattern === 'away' ? 'assets' : 'task');
function saveBlob(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 30000);
}
async function saveImage(original: boolean, d: Draft, take: number) {
  const img = new Image();
  img.src = original ? day : dawn;
  await img.decode();
  const [x, y] = (original ? '9:16' : d.ratio).split(':').map(Number);
  const canvas = document.createElement('canvas');
  canvas.width = original ? img.naturalWidth : d.model === seedream ? 2048 : 1024;
  canvas.height = Math.round((canvas.width * y) / x);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2d context');
  const alt = !original && take === 1;
  const scale = Math.max(canvas.width / img.width, canvas.height / img.height) * (alt ? 1.24 : 1);
  const w = img.width * scale,
    h = img.height * scale;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, (canvas.width - w) * (alt ? 0.77 : 0.5), (canvas.height - h) * (alt ? 0.43 : 0.5), w, h);
  const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!image) throw new Error('No image data');
  saveBlob(image, original ? '潮汐来信-参考图.png' : '潮汐来信-晨光' + (alt ? '-近景' : '') + '.png');
}

interface JourneyProps {
  children?: ReactNode;
  embedded?: boolean;
  onTransfer?: (s: string) => void;
  onExit?: () => void;
  startInPaper?: boolean;
  initialPrompt?: string;
}
export default function Journey({
  children,
  embedded = false,
  onTransfer,
  onExit,
  startInPaper = false,
  initialPrompt,
}: JourneyProps) {
  const [j, setJob] = useState<Job>(() => {
    const job = initial(embedded);
    if (embedded && job.scene === 'first' && job.phase === 'before' && initialPrompt?.trim() && initialPrompt.length <= 2000) {
      return { ...job, draft: { ...job.draft, prompt: initialPrompt } };
    }
    return job;
  });
  const [show, setShow] = useState<Screen>(() => validScreen(j));
  const [pane, setPane] = useState<Pane>(() => pageOf(j));
  const [pop, setPop] = useState<Pop>('none');
  const [dark, setDark] = useState(
    () => !startInPaper && new URLSearchParams(location.search).get('theme') !== 'paper',
  );
  const [notes, setNotes] = useState(() => new URLSearchParams(location.search).get('notes') !== 'off');
  const [compact, setCompact] = useState(() => matchMedia('(max-width:1050px)').matches);
  const [sheet, setSheet] = useState(false);
  const [memos, setMemos] = useState<Partial<Record<Scene, string>>>({});
  const [toast, setToast] = useState('');
  const [checkStep, setCheckStep] = useState(j.payWallet ? 'wallet' : 'shop');
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const selectedOrder = useRef<Purchase | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const memo = memos[j.scene] ?? localNote(j.scene);
  const [session, setSession] = useState(0);
  const stage = stageOf(j.phase);
  const patch = (data: Partial<Job>) => setJob((prev) => ({ ...prev, ...data }));
  const say = (s: string) => {
    window.clearTimeout(toastTimer.current);
    setToast(s);
    if (s) toastTimer.current = window.setTimeout(() => setToast(''), 2250);
  };
  function saveMemo(s: string) {
    setMemos((prev) => ({ ...prev, [j.scene]: s }));
    try {
      const storage = safeLocalStorage();
      if (storage) storage.setItem(keyFor(j.scene), s);
      else say('本机存储不可用，备注仅本页可见');
    } catch {
      say('本机存储不可用，备注仅本页可见');
    }
  }
  const edit = (d: Partial<Draft>) =>
    setJob((prev) => {
      if (['working', 'result', 'payment'].includes(prev.phase) || prev.phase === 'mismatch') return prev;
      const next = { ...prev.draft, ...d };
      if (!validDraft(next, prev.scene)) return prev;
      return { ...prev, draft: next, cancelled: false };
    });
  const toggle = (v: Pop) => setPop((prev) => (prev === v ? 'none' : v));
  const overlay = (s: Screen) => {
    setShow(s);
    setPop('none');
    setSheet(false);
  };
  const clear = () => {
    if (j.pattern === 'dialog' && show === 'resume') patch({ pattern: 'inline', hidden: true });
    overlay('none');
  };
  const view = (p: Pane) => {
    clear();
    setPane(p);
  };
  const restore = () => {
    if (j.pattern === 'away') patch({ pattern: 'inline', hidden: true });
    view('task');
  };
  function replace(value: Job, screen?: Screen) {
    say('');
    selectedOrder.current = null;
    setJob(value);
    setPane(pageOf(value));
    overlay(screen ?? validScreen(value));
    setCheckStep(value.payWallet ? 'wallet' : 'shop');
    setSession((n) => n + 1);
  }
  function openCase(id: Scene, where: Stage = 'pre', style: Pattern = 'inline') {
    if (where === 'pay' && !canPay(id)) {
      replace(start(id), id === 'member' ? 'copy' : 'usage');
      return;
    }
    replace(preview(id, where, style));
  }
  function pickStage(where: Stage) {
    if (where === 'pay' && !canPay(j.scene)) {
      replace({ ...start(j.scene), draft: { ...j.draft } }, j.scene === 'member' ? 'copy' : 'usage');
      return;
    }
    const draft = j.scene === 'trial' && j.draft.model === 2 ? { ...j.draft, model: 0 } : j.draft;
    let next = preview(j.scene, where, 'inline', draft);
    if (where === 'return' || where === 'post') {
      if (j.order && j.phase !== 'mismatch') {
        next = { ...next, order: { ...j.order, auto: false }, draft: { ...j.draft }, snapshot: { ...j.draft } };
        if (j.order.kind === 'trial') next.draft = { ...j.draft, model: 2, count: 1, ref: false };
        if (where === 'post' && !['annual', 'browse'].includes(j.scene))
          next = finish(submit({ ...next, phase: 'ready', done: 0, seq: 0 }));
      }
    }
    replace(next);
  }
  function choosePattern(mode: Pattern) {
    // Design controls deliberately start a new comparison, never a second real job.
    if (j.phase !== 'ready' || !j.order || !j.draft.prompt.trim()) {
      openCase('first', 'return', mode);
      return;
    }
    const ready: Job = {
      ...j,
      order: { ...j.order, auto: mode === 'auto' },
      seq: 0,
      done: 0,
      snapshot: { ...j.draft },
      hidden: false,
      pattern: mode,
    };
    if (mode === 'auto' && !authorize(ready)) {
      openCase('first', 'return', 'auto');
      return;
    }
    replace(mode === 'auto' ? submit(ready) : ready);
  }
  const reset = () => openCase(j.scene);
  function pay(charge = false) {
    if (!['before', 'deferred'].includes(j.phase) || !canPay(j.scene) || (charge && !canTopup(j.scene))) return;
    replace({ ...j, cancelled: false, payWallet: charge, phase: 'payment', snapshot: { ...j.draft } });
  }
  function back() {
    replace({ ...j, cancelled: true, hidden: true, payWallet: false, phase: 'before', order: null, snapshot: null });
  }
  const send = (action: string) => {
    setSheet(false);
    iframeRef.current?.contentWindow?.postMessage({ channel: 'od-flow-control', action }, '*');
  };
  function verify() {
    patch({ phase: 'sync', account: spaceName(j.scene), hidden: false });
    view('task');
  }
  function problem(type: Phase | 'cancel') {
    if (j.phase === 'payment' && type === 'pending') {
      const order =
        selectedOrder.current ??
        (checkStep === 'wallet' || j.payWallet
          ? existing(j.scene, 'topup', 10)
          : j.scene === 'trial'
            ? sampleOrder('first')
            : sampleOrder(j.scene));
      replace({ ...j, phase: 'pending', order, pattern: 'inline', hidden: false });
      return;
    }
    const v = preview('first', 'return');
    if (type === 'cancel') {
      replace({ ...start('first'), hidden: true, cancelled: true });
      return;
    }
    if (type === 'mismatch') v.account = '云杉工作室';
    if (type === 'updated') {
      v.draft = { ...v.draft, prompt: '镜头再靠近纸船一点，保留远处的灯塔、海鸥和晨光。' };
      v.order = { ...v.order!, auto: true };
    }
    if (type === 'failed') {
      v.seq = 1;
      v.done = 0;
    }
    replace({ ...v, phase: type });
  }
  function activate(kind: 'refresh' | 'trial' | 'owner' | 'use') {
    if (j.phase !== 'before' && j.phase !== 'deferred') return;
    if (kind === 'trial' && (j.scene !== 'trial' || j.draft.ref)) {
      say('请先移除参考图，再使用 Lite 试用');
      return;
    }
    const next = { ...j.draft };
    if (kind === 'trial') {
      next.model = 2;
      next.count = 1;
      next.ref = false;
    }
    replace({
      ...j,
      draft: next,
      phase: 'ready',
      pattern: 'inline',
      order: existing(j.scene, kind),
      snapshot: { ...next },
      hidden: false,
      cancelled: false,
    });
  }
  function run() {
    setJob((prev) => {
      const active: Job =
        prev.phase === 'before' && ['expiry', 'wallet'].includes(prev.scene)
          ? { ...prev, order: existing(prev.scene), phase: 'ready' }
          : prev;
      return submit(active);
    });
    overlay('none');
    setPane('task');
  }
  function main() {
    if (!j.draft.prompt.trim()) return;
    if (j.phase === 'before') {
      if (
        (j.hidden || j.cancelled) &&
        ['first', 'unlock', 'trial', 'member', 'text', 'once', 'ultra'].includes(j.scene)
      ) {
        patch({ hidden: false, cancelled: false });
        return;
      }
      overlay(
        j.scene === 'member'
          ? 'copy'
          : j.scene === 'often'
            ? 'spent'
            : ['expiry', 'wallet'].includes(j.scene)
              ? 'usage'
              : 'gate',
      );
      return;
    }
    if (j.phase === 'failed' || j.phase === 'ready') {
      if (quote(j.scene, j.draft, j.order).wallet > 0) {
        overlay('usage');
        return;
      }
      run();
    }
  }
  async function download(which: 'day' | 'dawn' | 'text' = 'dawn') {
    try {
      if (which === 'text')
        saveBlob(
          new Blob(['\ufeff潮汐来信 · 第一章\n寄往灯塔的信\n\n', story], { type: 'text/plain;charset=utf-8' }),
          '潮汐来信-开场白.txt',
        );
      else await saveImage(which === 'day', j.draft, j.take);
      say('已创建下载文件');
    } catch {
      say('浏览器未能创建下载文件');
    }
  }
  // Changing the return destination must not reload srcDoc and lose the selected plan.
  const offerAuto = !j.payWallet && canOfferAuto(j.scene, j.draft, j.pattern);
  const syncAutoConsent = useCallback(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { channel: 'od-flow-control', action: 'auto-consent', enabled: offerAuto },
      '*',
    );
  }, [offerAuto]);
  useLayoutEffect(syncAutoConsent, [syncAutoConsent]);
  const onCheckout = useEffectEvent((e: MessageEvent) => {
    const { event, data } = e.data;
    if (event === 'step' && ['checkout', 'wallet', 'shop'].includes(data?.step)) {
      setCheckStep(data.step);
      selectedOrder.current = acceptOrder(j.scene, data?.selection, j.draft, j.pattern);
    }
    if (event === 'back') {
      back();
      return true;
    }
    if (event !== 'paid') return;
    const order = acceptOrder(j.scene, data, j.draft, j.pattern);
    if (!order) {
      say('请重新选择适用的套餐或充值金额');
      return;
    }
    replace({
      ...j,
      phase: 'sync',
      order,
      hidden: false,
      pattern: j.pattern === 'away' ? 'away' : order.auto ? 'auto' : j.pattern,
    });
    return true;
  });
  useLayoutEffect(() => {
    if (j.phase !== 'payment') return;
    let settled = false;
    function receive(e: MessageEvent) {
      if (
        settled ||
        !iframeRef.current ||
        e.source !== iframeRef.current.contentWindow ||
        e.data?.channel !== 'od-flow-v1'
      ) return;
      settled = Boolean(onCheckout(e));
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [j.phase, session]);
  useEffect(() => {
    const root = shellRef.current;
    const observer = new ResizeObserver(([box]) => {
      if (!box.contentRect.width) return;
      const narrow = box.contentRect.width <= 1050;
      setCompact(narrow);
      if (!narrow) setSheet(false);
    });
    if (root) observer.observe(root);
    return () => {
      observer.disconnect();
      window.clearTimeout(toastTimer.current);
    };
  }, []);
  useEffect(() => {
    if (j.phase === 'working') {
      const t = window.setTimeout(() => setJob((prev) => finish(prev)), Math.max(0, 2300 - (Date.now() - j.startedAt)));
      return () => window.clearTimeout(t);
    }
    if (j.phase === 'sync') {
      const t = window.setTimeout(() => setJob((prev) => confirm(prev)), 1050);
      return () => window.clearTimeout(t);
    }
  }, [j.phase, j.startedAt, session]);
  useEffect(() => {
    if (embedded) return;
    try {
      safeSessionStorage()?.setItem(sessionKey(), JSON.stringify(j));
    } catch {
      console.warn('Review state will last until the tab reloads.');
    }
  }, [j, embedded]);
  useEffect(() => {
    if (j.phase === 'ready' && j.pattern === 'dialog') setShow('resume');
  }, [j.phase, j.pattern]);
  const ctx: JourneyAPI = {
    j,
    stage,
    show,
    pane,
    pop,
    embedded,
    dark,
    notes,
    compact,
    sheet,
    memo,
    toast,
    checkStep,
    edit,
    patch,
    setJob,
    overlay,
    view,
    toggle,
    openCase,
    pickStage,
    choosePattern,
    problem,
    pay,
    back,
    send,
    verify,
    activate,
    run,
    main,
    restore,
    download,
    say,
    clear,
    reset,
    toggleTheme: () => setDark(!dark),
    toggleNotes: () => {
      setPop('none');
      if (compact) setSheet(!sheet);
      else setNotes(!notes);
    },
    saveMemo,
    onTransfer,
    onExit,
  };
  const screen = ['flow', 'original', 'facts', 'exceptions', 'reason'].includes(show);
  const config = {
    scene: j.scene,
    model: j.draft.model,
    topup: canTopup(j.scene),
    wallet: j.payWallet,
    target: scenes[j.scene].target,
  };
  return (
    <Context.Provider value={ctx}>
      <div
        ref={shellRef}
        className="j-journey"
        data-embedded={embedded || undefined}
        data-motion-ui=""
        data-theme="paper"
        data-phase={j.phase}
        data-case={j.scene}
        data-orders={j.seq}
        data-finished={j.done}
        onPointerDownCapture={(e) => {
          if (pop !== 'none' && !(e.target as Element).closest('.j-drop')) setPop('none');
        }}
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.key !== 'Escape') return;
          if (pop !== 'none') setPop('none');
          else if (show !== 'none') clear();
          else if (sheet) setSheet(false);
          else if (j.phase === 'payment') back();
        }}
      >
        <div className="j-surface" inert={screen || undefined}>
          <ReviewTop>{children}</ReviewTop>
          <div className="j-body">
            <main
              className="j-demo"
              data-motion-ui=""
              data-theme={dark ? 'dark' : 'paper'}
              aria-label="OpenDesign 交互原型"
              inert={sheet || undefined}
            >
              <div className="j-preview" key={session}>
                <Studio />
                {j.phase === 'payment' && (
                  <iframe
                    allow="focus-without-user-activation *"
                    title="选购与付款 · 本地演示"
                    ref={iframeRef}
                    onLoad={syncAutoConsent}
                    className="j-checkout"
                    sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
                    srcDoc={checkout.replace('__OD_CONFIG__', () => JSON.stringify(config))}
                  />
                )}
              </div>
              <ProductDialogs />
              <Toast />
            </main>
            <Rail />
          </div>
        </div>
        <ReviewDialogs />
      </div>
    </Context.Provider>
  );
}
