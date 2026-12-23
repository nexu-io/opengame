import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { RemixIcon } from '../../../../packages/design-system/react/RemixIcons';
import { MigrationDestination } from './MigrationDestination';
import { Skeleton } from '../../components/ui/Skeleton';
import { getMigrationPicker, MigrationItems, MigrationPicker, MigrationSelection, MigrationTotals } from './MigrationItems';
import {
  defaultMockMigrationAdapter,
  isOversized,
  type AccountMatchResult,
  type CloudMigrationAdapter,
  type LocalMigrationItem,
  type LocalScanResult,
  type MigrationBatch,
  type MigrationWorkspaceOption,
} from './migrationAdapter';
import './migration.css';

type Phase = 'loading' | 'error' | 'empty' | 'account' | 'login' | 'signingIn' | 'signedIn'
  | 'select' | 'uploading' | 'partial' | 'done';

const titles: Record<Phase, string> = {
  loading: '从桌面端导入',
  error: '无法读取桌面端项目',
  empty: '没有可导入的项目',
  account: '从桌面端导入',
  login: '登录网页版',
  signingIn: '正在登录网页版',
  signedIn: '登录成功',
  select: '选择要导入的项目',
  uploading: '正在导入',
  partial: '部分内容未导入',
  done: '导入完成',
};

const entryLabels: Partial<Record<Phase, string>> = {
  select: '继续导入',
  uploading: '查看导入进度',
  partial: '处理未完成项',
  done: '查看导入结果',
};

interface Upload {
  id: string;
  account: string;
  workspace: MigrationWorkspaceOption;
  items: LocalMigrationItem[];
  completed: Set<string>;
}

export interface DesktopMigrationModalProps {
  open: boolean;
  onClose: () => void;
  onCompleted: (batch: MigrationBatch) => void;
  onViewItems: () => void;
  onEntryChange: (label: string) => void;
  history: MigrationBatch[];
  adapter?: CloudMigrationAdapter;
}

function preferredSpace(scan: LocalScanResult) {
  return (scan.workspaces.find(ws => ws.kind === 'personal') ?? scan.workspaces.find(ws => ws.kind === 'team'))?.id ?? '';
}

export function DesktopMigrationModal({
  open, onClose, onCompleted, onViewItems, onEntryChange, history, adapter = defaultMockMigrationAdapter,
}: DesktopMigrationModalProps) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [source, setSource] = useState<{ account: AccountMatchResult; scan: LocalScanResult }>();
  // Keep the simulated web session local to this demo, independent of the app's login.
  const [demoWebEmail, setDemoWebEmail] = useState<string>();
  const [pendingAccount, setPendingAccount] = useState('');
  const [spaceId, setSpaceId] = useState('');
  const [category, setCategory] = useState('editable');
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [job, setJob] = useState<Upload>();
  const [progress, setProgress] = useState({ percent: 0, message: '' });
  const busy = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const scan = source?.scan;
  const accounts = source?.account;
  const account = demoWebEmail ?? accounts?.cloudEmail ?? '';
  const needsLogin = Boolean(pendingAccount && pendingAccount !== account);
  const loginStep = phase === 'login' || phase === 'signingIn' || phase === 'signedIn';
  const workspace = scan?.workspaces.find(ws => ws.id === spaceId && ws.kind !== 'enterprise_locked');
  const existing = new Set(history
    .filter(batch => batch.account === account && batch.workspace.id === spaceId)
    .flatMap(batch => batch.items.map(item => item.sourceId)));
  const selected = scan?.items.filter(item => selection.has(item.id) && !existing.has(item.id) && !isOversized(item)) ?? [];
  const remaining = job?.items.filter(item => !job.completed.has(item.id)) ?? [];
  const choosing = phase === 'select';
  const picker = choosing && scan ? getMigrationPicker(scan.items, category, { selected: selection, existing, update }) : null;
  // Only imports that went through account selection have a previous step.
  const backToAccounts = choosing && pendingAccount ? () => setPhase('account') : undefined;
  const usingDesktopAccount = account === accounts?.desktopEmail;

  // Dismissing the dialog leaves the draft or running job intact on the project page.
  useEffect(() => {
    onEntryChange(entryLabels[phase] ?? '从桌面端导入');
    if (open) heading.current?.focus({ preventScroll: true });
  }, [open, phase, onEntryChange]);

  useEffect(() => {
    if (!open || phase !== 'loading') return;
    let active = true;
    Promise.all([adapter.checkAccountMatch(), adapter.scanLocalProjects()]).then(([identity, data]) => {
      if (!active) return;
      const items = [...data.items].sort((a, b) => b.sizeMb - a.sizeMb);
      setSource({ account: identity, scan: { ...data, items } });
      setCategory('editable');
      setPendingAccount('');
      setSpaceId(preferredSpace(data));
      setSelection(new Set(items
        .filter(item => item.defaultSelected && item.bucket !== 'external_dir' && !isOversized(item))
        .map(item => item.id)));
      const matched = identity.matched || demoWebEmail === identity.desktopEmail;
      setPhase(!data.items.length ? 'empty' : matched ? 'select' : 'account');
    }).catch(() => { if (active) setPhase('error'); });
    return () => { active = false; };
  }, [open, phase, adapter, demoWebEmail]);

  useEffect(() => {
    if (!open || !scan || phase !== 'signingIn' || !pendingAccount) return;
    const timer = window.setTimeout(() => {
      setDemoWebEmail(pendingAccount);
      setSpaceId(preferredSpace(scan));
      setPhase('signedIn');
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [open, phase, scan, pendingAccount]);

  useEffect(() => {
    if (!open || phase !== 'signedIn') return;
    const timer = window.setTimeout(() => setPhase('select'), 900);
    return () => window.clearTimeout(timer);
  }, [open, phase]);

  function confirmAccount() {
    if (!pendingAccount || !scan) return;
    setPhase(needsLogin ? 'login' : 'select');
  }

  function reset() {
    if (phase === 'partial') {
      const saved = history.find(batch => batch.id === job?.id);
      if (saved) onCompleted({ ...saved, partial: false });
    }
    onClose();
    setSource(undefined);
    setJob(undefined);
    setPhase('loading');
  }

  function dismiss() {
    if (phase === 'done' || phase === 'error' || phase === 'empty') return reset();
    if (loginStep) setPhase(phase === 'signedIn' ? 'select' : 'account');
    onClose();
  }

  function update(items: LocalMigrationItem[], checked: boolean) {
    setSelection(prev => {
      const next = new Set(prev);
      for (const item of items) {
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  }

  async function upload(batch: Upload) {
    if (busy.current || batch.workspace.kind === 'enterprise_locked') return;
    const ids = batch.items.filter(item => !batch.completed.has(item.id)).map(item => item.id);
    if (!ids.length) return;
    busy.current = true;
    setJob(batch);
    setPhase('uploading');
    setProgress({ percent: 0, message: '正在准备导入…' });
    const completed = new Set(batch.completed);
    try {
      const result = await adapter.startMigrationUpload({
        targetAccount: batch.account,
        workspaceId: batch.workspace.id,
        selectedIds: ids,
        onProgress: (percent, message) => setProgress({ percent, message }),
      });
      for (const id of result.uploadedIds) {
        if (ids.includes(id) && !result.failedIds.includes(id)) completed.add(id);
      }
    } catch {
      // Keep confirmed items. Any unconfirmed IDs remain retryable in this batch.
    } finally {
      busy.current = false;
    }
    const partial = completed.size < batch.items.length;
    setJob({ ...batch, completed });
    if (completed.size) {
      onCompleted({
        id: batch.id, account: batch.account, workspace: batch.workspace, partial,
        items: batch.items.filter(item => completed.has(item.id)).map(item => ({
          id: `cloud-${item.id}`,
          sourceId: item.id,
          title: item.title,
          formatLabel: item.formatLabel,
          editable: item.bucket === 'editable',
          workspaceName: batch.workspace.name,
          sourceLabel: '桌面端',
          migratedAt: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
          sharedByTeam: batch.workspace.kind === 'team',
        })),
      });
    }
    setPhase(partial ? 'partial' : 'done');
  }

  function begin() {
    if (choosing && workspace && account && selected.length) {
      void upload({ id: crypto.randomUUID(), account, workspace, items: selected, completed: new Set() });
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!next) dismiss(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="om-mig-backdrop" />
        <Dialog.Popup className="om-mig-popup om-mig-wizard" initialFocus={heading}>
          <div className="om-mig-header">
            <div className="om-mig-header-main">
              <Dialog.Title className="om-mig-title" ref={heading} tabIndex={-1}>{titles[phase]}</Dialog.Title>
            </div>
            <IconButton type="button" aria-label="关闭" icon={<RemixIcon name="close-line" size={16} />} onClick={dismiss} />
          </div>

          <div className="om-mig-body" key={phase}>
            {phase === 'loading' && (
              <div role="status" className="om-mig-group">
                正在读取桌面端项目…
                <Skeleton className="om-mig-loading" />
              </div>
            )}
            {phase === 'error' && <p role="alert">请确认桌面端已打开，然后重新读取项目列表。</p>}
            {phase === 'empty' && <p>没有找到可导入的项目。请检查桌面端账号和项目列表，然后重新扫描。</p>}
            {phase === 'account' && accounts && (
              <>
                <p>{usingDesktopAccount ? '请选择接收项目的账号。' : '桌面端和网页端账号不同，请选择接收项目的账号。'}</p>
                <RadioGroup className="om-mig-options" aria-label="接收项目的账号"
                  value={pendingAccount} onValueChange={setPendingAccount}>
                  {[
                    { email: accounts.cloudEmail, label: usingDesktopAccount ? '原网页账号' : '当前网页账号', icon: 'global-line' },
                    { email: accounts.desktopEmail, label: usingDesktopAccount ? '桌面端账号（当前登录）' : '桌面端账号', icon: 'computer-line' },
                  ].map(option => (
                    <Radio.Root key={option.email} value={option.email} className="om-mig-account">
                      <RemixIcon name={option.icon} size={20} />
                      <span className="om-mig-account-copy">
                        <span className="om-mig-muted">{option.label}</span>
                        <strong>{option.email}</strong>
                      </span>
                    </Radio.Root>
                  ))}
                </RadioGroup>
                <p className="om-mig-muted" role="status">
                  {needsLogin
                    ? `需要在网页端登录 ${pendingAccount}，登录后将自动返回导入流程。`
                    : '桌面端的项目会继续保留'}
                </p>
              </>
            )}
            {loginStep && (
              <div className="om-mig-login" role="status">
                <span className="om-mig-login-icon">
                  <RemixIcon name={phase === 'signedIn' ? 'check-line' : 'account-circle-line'} size={28} />
                </span>
                <strong>{pendingAccount}</strong>
                <p className="om-mig-muted">
                  {phase === 'signedIn' ? '正在返回项目选择…'
                    : phase === 'signingIn' ? '正在验证账号…'
                    : `将从 ${account} 切换到此账号。`}
                </p>
              </div>
            )}
            {choosing && scan && accounts && (
              <>
                <MigrationDestination account={account} workspace={workspace} picker={{
                  spaces: scan.workspaces,
                  onSelect: setSpaceId,
                  onChangeAccount: backToAccounts,
                }} />
                {existing.size > 0 && <p className="om-mig-muted">已导入此空间的项目会自动跳过。</p>}
                {picker && <MigrationPicker picker={picker} onChange={setCategory} />}
              </>
            )}
            {job && (
              <>
                <MigrationDestination account={job.account} workspace={job.workspace} />
                {phase === 'uploading' && (
                  <div className="om-mig-group">
                    <div className="om-mig-pair" role="status"><strong>{progress.message}</strong><span>{progress.percent}%</span></div>
                    <div className="om-mig-progress-track" role="progressbar" aria-label="导入进度" aria-valuenow={progress.percent}>
                      <div className="om-mig-progress-fill" style={{ width: `${progress.percent}%` }} />
                    </div>
                    <p className="om-mig-muted">可以关闭弹窗，导入期间请勿关闭或刷新当前网页</p>
                  </div>
                )}
                {phase === 'partial' && (
                  <>
                    <p role="alert">已导入 {job.completed.size} 项，{remaining.length} 项未完成。重试时只会导入以下内容。</p>
                    <MigrationItems items={remaining} />
                  </>
                )}
                {phase === 'done' && (
                  <h3 className="om-mig-section-title om-mig-complete">
                    <RemixIcon name="checkbox-circle-fill" size={18} aria-hidden="true" />
                    <span>已导入 <MigrationTotals items={job.items} /></span>
                  </h3>
                )}
              </>
            )}
          </div>

          <div className="om-mig-footer">
            {picker && <MigrationSelection picker={picker} selected={selected} />}
            {loginStep && <span className="om-mig-muted">演示模式 · 不会切换真实账号</span>}
            <div className="om-mig-footer-actions">
              {phase === 'account' && (
                <Button type="button" variant="primary" disabled={!pendingAccount} onClick={confirmAccount}>
                  {needsLogin ? '切换账号并继续' : '下一步'}
                </Button>
              )}
              {(phase === 'login' || phase === 'signingIn') && (
                <>
                  <Button type="button" variant="ghost" onClick={() => setPhase('account')}>取消切换</Button>
                  <Button type="button" variant="primary" loading={phase === 'signingIn'}
                    disabled={phase === 'signingIn'} onClick={() => setPhase('signingIn')}>
                    {phase === 'signingIn' ? '登录中…' : '模拟登录'}
                  </Button>
                </>
              )}
              {(phase === 'error' || phase === 'empty') && <Button type="button" variant="primary" onClick={() => setPhase('loading')}>重新扫描</Button>}
              {choosing && (
                <>
                  {backToAccounts && (
                    <Button type="button" variant="secondary" className="border-0 bg-[var(--motion-border-subtle)] enabled:hover:bg-press" onClick={backToAccounts}>
                      上一步
                    </Button>
                  )}
                  <Button type="button" variant="primary" disabled={!selected.length || !workspace || !account} onClick={begin}>
                    开始导入
                  </Button>
                </>
              )}
              {phase === 'uploading' && <Button type="button" variant="primary" onClick={onClose}>在后台继续</Button>}
              {phase === 'partial' && job && (
                <>
                  <Button type="button" variant="ghost" onClick={reset}>结束本次导入</Button>
                  <Button type="button" variant="primary" onClick={() => void upload(job)}>重试 {remaining.length} 项</Button>
                </>
              )}
              {phase === 'done' && <Button type="button" variant="primary" onClick={() => { reset(); onViewItems(); }}>查看本次导入</Button>}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
