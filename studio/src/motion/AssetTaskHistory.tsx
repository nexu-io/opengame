import { Badge } from 'open-design-ui-studio/badge';
import { RiArrowDownSLine, RiArrowRightUpLine, RiChat1Line, RiChatCheckLine, RiCheckLine, RiCheckboxCircleLine, RiErrorWarningLine, RiHistoryLine, RiLoader4Line, RiRefreshLine, RiSearchLine, RiShieldCheckLine, RiSparklingLine, RiStackLine, RiStopCircleLine } from 'open-design-ui-studio/icons';
import { Button } from "open-design-ui-studio/button";
import { Tooltip, TooltipTrigger, TooltipContent } from 'open-design-ui-studio/tooltip';
import { useState, type ReactElement, type ComponentProps } from 'react';
import { Popover, PopoverTrigger, PopoverContent } from 'open-design-ui-studio/popover';
import { Input } from 'open-design-ui-studio/input';
import { useI18n } from '../i18n/I18n';
import { creationIcons } from './AssetCreationVisuals';
import { isActiveAssetTask, taskStateIcon, taskStateLabel, type AssetTask, type AssetTaskMode } from './assetTasks';

/** The same persistent task entry lives in the gallery and single-asset workspace. */
export function AssetTaskMenu({ disabled, ...history }: Omit<ComponentProps<typeof AssetTaskHistory>, 'trigger'> & { disabled?: boolean }) {
  const { t } = useI18n();
  const active = history.tasks.filter(isActiveAssetTask).length;
  const waiting = history.tasks.filter(task => task.state === 'waiting').length;
  const state = history.error ? 'failed' : waiting ? 'waiting' : active ? 'running' : 'idle';
  const spinning = state === 'running' || history.loading && !history.tasks.length;
  const count = history.error ? t('Task status unavailable') : waiting ? t('{count} awaiting approval', { count: waiting })
    : active ? t('{count} in progress', { count: active }) : history.tasks.length || undefined;
  const StatusIcon = spinning ? RiLoader4Line : state === 'waiting' ? RiShieldCheckLine : RiHistoryLine;
  return <AssetTaskHistory {...history} trigger={<Button variant="outline" className="om-task-history-trigger" data-state={state} disabled={disabled} aria-label={t('View tasks')}>
    <StatusIcon size={16} className={spinning ? 'animate-spin motion-reduce:animate-none' : undefined} />
    <span>{t('Tasks')}</span>{count !== undefined && <span className="om-task-count" role="status">{count}</span>}<RiArrowDownSLine size={14} />
  </Button>} />;
}

const taskIcons = {
  'error-warning-line': RiErrorWarningLine, 'shield-check-line': RiShieldCheckLine,
  'loader-4-line': RiLoader4Line, 'stop-circle-line': RiStopCircleLine,
  'checkbox-circle-line': RiCheckboxCircleLine, 'chat-check-line': RiChatCheckLine,
};

export function AssetTaskHistory({ tasks, selectedKey, loading, error, onRetry, onSelect, trigger, tooltip }: {
  tasks: AssetTask[]; selectedKey?: string; loading: boolean; error?: string; onRetry: () => void;
  onSelect: (task: AssetTask) => void; trigger: ReactElement; tooltip?: string;
}) {
  const { t, formatDate } = useI18n();
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [filter, setFilter] = useState<AssetTaskMode | 'all'>('all');
  const visible = tasks.filter(task => (filter === 'all' || task.mode === filter) && `${task.title} ${task.detail}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const anchor = <PopoverTrigger render={trigger} />;
  return <Popover modal={false} open={open} onOpenChange={setOpen}>
    {tooltip ? <Tooltip><TooltipTrigger render={anchor} /><TooltipContent positionerClassName="z-200">{tooltip}</TooltipContent></Tooltip> : anchor}
    <PopoverContent data-odui-surface="studio" positionerClassName="z-200" align="end" aria-label={t('Task history')} className="om-task-history">
    <div className="om-task-history-heading"><RiHistoryLine size={16} /><strong>{t('Task history')}</strong><Badge variant="neutral" size="sm" count={tasks.length} showZero /></div>
    <Input prefix={<RiSearchLine size={15} />} aria-label={t('Search tasks')} placeholder={t('Search tasks')} value={query} onChange={event => setQuery(event.target.value)} />
    <div className="om-task-filters" role="group" aria-label={t('Task type')}>{(['all', 'direct', 'agent'] as const).map(value => <Button variant={filter === value ? 'secondary' : 'ghost'} size="sm" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value !== 'all' && (value === 'direct' ? <RiSparklingLine size={14} /> : <RiChat1Line size={14} />)}{t(value === 'all' ? 'All tasks' : value === 'direct' ? 'Generate' : 'Agent')}</Button>)}</div>
    {error && <div className="om-task-history-notice" role="status"><p>{t('Could not load task history')}</p><Button variant="ghost" onClick={onRetry}><RiRefreshLine size={14} />{t('Retry')}</Button></div>}
    <div className="om-task-history-list" aria-label={t('Tasks')} aria-busy={loading}>
      {!visible.length && <p className="text-(--od-muted) om-task-history-empty">{t(loading ? 'Loading tasks…' : query || filter !== 'all' ? 'No matching tasks' : 'Your creative tasks will appear here.')}</p>}
      {visible.map(task => {
        const KindIcon = task.mode === 'agent' ? RiChat1Line : creationIcons[task.tone];
        const StateIcon = taskIcons[taskStateIcon(task)];
        return <Button variant={task.key === selectedKey ? 'secondary' : 'ghost'} className="om-task-item h-auto" key={task.key} data-state={task.state} aria-current={task.key === selectedKey ? 'true' : undefined} onClick={() => { setOpen(false); onSelect(task); }}>
        <KindIcon size={16} className="shrink-0" />
        <span className="om-task-item-copy"><Tooltip><TooltipTrigger render={<strong>{task.title}</strong>} /><TooltipContent positionerClassName="z-200">{task.title}</TooltipContent></Tooltip><span><span className="om-task-state"><StateIcon size={12} className={task.state === 'running' || task.state === 'queued' ? 'animate-spin motion-reduce:animate-none' : undefined} />{t(taskStateLabel(task))}</span><span className="om-task-item-detail">{task.mode === 'agent' ? t(task.detail) : task.detail}</span></span></span>
        <span className="om-task-item-end"><time dateTime={new Date(task.updatedAt).toISOString()}>{formatDate(task.updatedAt, { month: 'short', day: 'numeric' })}</time>{task.key === selectedKey ? <RiCheckLine size={14} /> : <RiArrowRightUpLine size={13} />}</span>
      </Button>;
      })}
    </div>
    <div className="om-task-history-footer"><RiStackLine size={13} /><span>{t('Model generation tasks, together.')}</span></div>
    </PopoverContent>
  </Popover>;
}
