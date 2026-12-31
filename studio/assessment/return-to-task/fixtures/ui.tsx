import { createContext, useContext, useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import {
  RiCloseLine,
  RiArrowRightSLine,
  RiCheckboxCircleFill,
  RiInformationLine,
  RiLoader4Line,
} from 'open-design-ui/icons';
import type { Job, Scene, Draft, Stage, Pattern, Phase } from './model';
import { imageSize, modelNames, seedream } from './model';
import black from '../../../../packages/design-system/opendesign-dark.svg?inline';
import white from '../../../../packages/design-system/opendesign-light.svg?inline';
import mark from '../../../../packages/design-system/brand/loading-mark.svg?inline';
import bytedance from '../../../../packages/design-system/providers/models/bytedance-color.svg?inline';
import banana from '../../../../packages/design-system/providers/models/nano-banana-color.svg?inline';
import deepseek from '../../../../packages/design-system/providers/deepseek-color.svg?inline';
import gpt from '../../../../packages/design-system/providers/openai.svg?inline';
const identity = { black, white, mark, banana, deepseek, gpt };
import day from './art/day.webp?inline';
import dawn from './art/dawn.webp?inline';
import plan from './art/plan.webp?inline';
import balance from './art/balance.webp?inline';

export { identity, day, dawn, plan, balance };
export type Screen =
  | 'none'
  | 'gate'
  | 'usage'
  | 'bill'
  | 'resume'
  | 'copy'
  | 'spent'
  | 'account'
  | 'draft'
  | 'zoom'
  | 'compare'
  | 'reason'
  | 'choose'
  | 'annual'
  | 'ledger'
  | 'original'
  | 'flow'
  | 'scenarios'
  | 'exceptions'
  | 'facts'
  | 'keep'
  | 'after'
  | 'overflow'
  | 'transfer';
export type Pane = 'task' | 'history' | 'assets';
export type Pop = 'none' | 'model' | 'ratio' | 'quantity' | 'mode' | 'scene' | 'profile' | 'workspace';
export type Journey = {
  j: Job;
  stage: Stage;
  show: Screen;
  pane: Pane;
  pop: Pop;
  embedded: boolean;
  dark: boolean;
  notes: boolean;
  compact: boolean;
  sheet: boolean;
  memo: string;
  toast: string;
  checkStep: string;
  edit: (a: Partial<Draft>) => void;
  patch: (a: Partial<Job>) => void;
  setJob: (a: Job) => void;
  overlay: (a: Screen) => void;
  view: (a: Pane) => void;
  toggle: (a: Pop) => void;
  openCase: (id: Scene, stage?: Stage, pattern?: Pattern) => void;
  pickStage: (a: Stage) => void;
  choosePattern: (a: Pattern) => void;
  problem: (a: Phase | 'cancel') => void;
  pay: (charge?: boolean) => void;
  back: () => void;
  send: (key: string) => void;
  verify: () => void;
  activate: (x: 'refresh' | 'trial' | 'owner' | 'use') => void;
  run: () => void;
  main: () => void;
  restore: () => void;
  download: (pic?: 'day' | 'dawn' | 'text') => void;
  say: (a: string) => void;
  clear: () => void;
  reset: () => void;
  toggleTheme: () => void;
  toggleNotes: () => void;
  saveMemo: (a: string) => void;
  onTransfer?: (s: string) => void;
  onExit?: () => void;
};
export const Context = createContext<Journey | null>(null);
export const useJ = () => useContext(Context)!;
type Control = ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode; act?: string };
export function B({ children, className = '', act, ...props }: Control) {
  return (
    <Button type="button" variant="plain" className={'j-button ' + className} data-do={act} {...props}>
      {children}
    </Button>
  );
}
export function I({
  icon,
  label,
  onClick,
  className = '',
  act,
  disabled,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  className?: string;
  act?: string;
  disabled?: boolean;
}) {
  return (
    <IconButton
      type="button"
      variant="plain"
      className={'j-button j-icon ' + className}
      data-do={act}
      icon={icon}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
    />
  );
}
export function Brand({ model = 0, size = 17 }: { model?: number; size?: number }) {
  const src =
    model === seedream ? bytedance : model === 3 ? identity.deepseek : model === 1 ? identity.gpt : identity.banana;
  return <img className={model === 1 ? 'j-gpt' : ''} src={src} alt="" width={size} height={size} />;
}
export function Mini({ draft, image = day }: { draft: Draft; image?: string }) {
  const txt = draft.model === 3;
  return (
    <div className="j-mini">
      {!txt && <img src={image} alt="潮汐来信 · 纸船与灯塔" />}
      <div>
        <b>{txt ? '潮汐来信 · 开场白' : '潮汐来信 · 封面'}</b>
        <small>
          {modelNames[draft.model]}
          {!txt && ` · ${draft.ratio} · ${imageSize(draft.model)} · ${draft.count} 张`}
        </small>
      </div>
    </div>
  );
}
export function L({ k, v, bold = false }: { k: ReactNode; v: ReactNode; bold?: boolean }) {
  return (
    <div className={'j-line' + (bold ? ' j-total' : '')}>
      <span>{k}</span>
      <b>{v}</b>
    </div>
  );
}
export function Jump({ children, onClick, act }: { children: ReactNode; onClick: () => void; act?: string }) {
  return (
    <B className="j-text-link" onClick={onClick} act={act}>
      {children}
      <RiArrowRightSLine />
    </B>
  );
}
export function Busy() {
  return <RiLoader4Line size={18} className="j-spin" />;
}
export function Toast() {
  const { toast } = useJ();
  return toast ? (
    <div className="j-toast" role="status">
      <RiCheckboxCircleFill className="j-good" size={17} />
      {toast}
    </div>
  ) : null;
}
export function Hint({ children }: { children: ReactNode }) {
  return (
    <div className="j-hint">
      <RiInformationLine size={15} />
      <span>{children}</span>
    </div>
  );
}
export function Panel({
  title,
  children,
  close,
  cls = '',
  label,
}: {
  title?: ReactNode;
  children: ReactNode;
  close?: () => void;
  cls?: string;
  label?: string;
}) {
  const { clear, show } = useJ(),
    ref = useRef<HTMLElement>(null);
  const dismiss = close ?? clear;
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const root = box.getRootNode() as Document | ShadowRoot;
    const before = root.activeElement as HTMLElement | null;
    box.focus({ preventScroll: true });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [show]);
  return (
    <div
      className={'j-backdrop ' + cls}
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
    >
      <section
        ref={ref}
        role="dialog"
        aria-label={label ?? (typeof title === 'string' ? title : '查看详情')}
        tabIndex={-1}
        className="j-dialog"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            dismiss();
          }
          if (e.key === 'Tab') {
            const box = e.currentTarget,
              nodes = Array.from(
                box.querySelectorAll<HTMLElement>('button:not(:disabled),[href],input,textarea,select,[tabindex="0"]'),
              ).filter((a) => a.getClientRects().length);
            const first = nodes[0],
              last = nodes[nodes.length - 1],
              a = (box.getRootNode() as Document | ShadowRoot).activeElement;
            if (e.shiftKey && (a === first || a === box)) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && a === last) {
              e.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <div className="j-dialog-head">
          {title && <h2>{title}</h2>}
          <I className="j-dialog-x" label="关闭" act="close" icon={<RiCloseLine size={20} />} onClick={dismiss} />
        </div>
        {children}
      </section>
    </div>
  );
}
