import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import { Tab, TabPanel, Tabs, TabsList } from '../../components/ui/Tabs';
import { Checkbox } from '../../components/ui/Checkbox';
import { Tooltip } from '../../components/ui/Tooltip';
import { RemixIcon } from '../../../../packages/design-system/react/RemixIcons';
import { isOversized, PROJECT_SIZE_LIMIT_MB, type LocalMigrationItem, type MigrationBucket } from './migrationAdapter';

const groupNames: Record<MigrationBucket, string> = {
  editable: '设计项目',
  archived: '设计体系/资产',
  external_dir: '外部文件夹',
};

function MigrationCounts({ items }: { items: LocalMigrationItem[] }) {
  const folders = items.filter(item => item.bucket === 'external_dir').length;
  const projects = items.length - folders;
  return (
    <>
      {(projects > 0 || !folders) && <><span className="om-mig-number">{projects}</span> 个项目</>}
      {projects > 0 && folders > 0 && '、'}
      {folders > 0 && <><span className="om-mig-number">{folders}</span> 个文件夹</>}
    </>
  );
}

export function MigrationTotals({ items }: { items: LocalMigrationItem[] }) {
  const size = Number(items.reduce((sum, item) => sum + item.sizeMb, 0).toFixed(2));
  return <><MigrationCounts items={items} /> · <span className="om-mig-number">{size}</span> MB</>;
}

function FolderContents({ item }: { item: LocalMigrationItem }) {
  const files = item.externalFiles?.filter(file => file.included) ?? [];
  const skipped = [...(item.skippedSensitiveFiles ?? []), ...(item.externalFiles ?? []).filter(f => !f.included).map(f => f.name)];
  return (
    <div className="om-mig-file-list om-mig-muted">
      {files.map(file => (
        <div className="om-mig-pair" key={file.name}>
          <span>{file.name}</span><span className="om-mig-size">{file.sizeMb} MB</span>
        </div>
      ))}
      {skipped.length > 0 && <span>已排除 {skipped.join('、')}</span>}
    </div>
  );
}

interface Selection {
  selected: Set<string>;
  existing: Set<string>;
  update: (items: LocalMigrationItem[], checked: boolean) => void;
}

const buckets = Object.keys(groupNames) as MigrationBucket[];

function FolderRow({ item, selection }: { item: LocalMigrationItem; selection?: Selection }) {
  const [open, setOpen] = useState(false);
  const expanded = !selection || open;
  const existing = selection?.existing.has(item.id);
  const summary = (
    <>
      <span className="om-mig-item-copy">
        <span>{item.title}</span>
        <span className="om-mig-muted">{existing ? '已导入' : item.externalPath}</span>
      </span>
      <span className="om-mig-size om-mig-muted">{item.sizeMb} MB</span>
    </>
  );
  return (
    <div className="om-mig-folder" data-expanded={expanded}>
      <div className="om-mig-row">
        {selection ? (
          <>
            <Checkbox roundedCheck aria-label={`选择 ${item.title}`} disabled={existing}
              checked={!existing && selection.selected.has(item.id)}
              onCheckedChange={value => selection.update([item], value)} />
            <Button type="button" variant="plain" className="om-mig-folder-toggle"
              aria-expanded={expanded} onClick={() => setOpen(value => !value)}>
              {summary}
              <RemixIcon name={expanded ? 'arrow-down-s-line' : 'arrow-right-s-line'} size={16} />
            </Button>
          </>
        ) : <><RemixIcon name="folder-line" size={16} />{summary}</>}
      </div>
      {expanded && <FolderContents item={item} />}
    </div>
  );
}

function MigrationRows({ items, selection }: { items: LocalMigrationItem[]; selection?: Selection }) {
  return items.map(item => {
    if (item.bucket === 'external_dir') return <FolderRow key={item.id} item={item} selection={selection} />;
    const oversized = isOversized(item);
    const existing = Boolean(selection?.existing.has(item.id));
    const disabled = oversized || existing;
    const checked = !disabled && (!selection || selection.selected.has(item.id));
    const content = (
      <>
        {selection
          ? <Checkbox roundedCheck checked={checked} disabled={disabled}
              onCheckedChange={value => selection.update([item], value)} />
          : <RemixIcon name="file-line" size={16} />}
        <span className="om-badge" data-bucket={item.bucket}>{item.formatLabel}</span>
        <span className="om-mig-item-copy">
          <span>{item.title}</span>
          {existing && <span className="om-mig-muted">已导入</span>}
        </span>
        <span className="om-mig-size om-mig-muted">
          {oversized && <RemixIcon name="information-line" size={14} />}
          {item.sizeMb} MB
        </span>
      </>
    );
    const row = selection
      ? <label className="om-mig-row" data-disabled={disabled} tabIndex={oversized ? 0 : undefined}>{content}</label>
      : <div className="om-mig-row">{content}</div>;
    return (
      <div key={item.id}>
        {oversized && selection
          ? <Tooltip label={`超过${PROJECT_SIZE_LIMIT_MB}MB无法导入，请在桌面端压缩`}
              popupClassName="om-mig-limit-tooltip" sideOffset={0} wrap>
              {row}
            </Tooltip>
          : row}
      </div>
    );
  });
}

export function MigrationItems({ items }: { items: LocalMigrationItem[] }) {
  return buckets.map(bucket => {
    const group = items.filter(item => item.bucket === bucket);
    if (!group.length) return null;
    return (
      <section className="om-mig-group" key={bucket} aria-label={groupNames[bucket]}>
        <h3 className="om-mig-section-title">{groupNames[bucket]} · {group.length}</h3>
        <MigrationRows items={group} />
      </section>
    );
  });
}

export function getMigrationPicker(items: LocalMigrationItem[], category: string, selection: Selection) {
  const groups = buckets.map(bucket => {
    const group = items.filter(item => item.bucket === bucket);
    const available = group.filter(item => !isOversized(item) && !selection.existing.has(item.id));
    const checked = available.filter(item => selection.selected.has(item.id)).length;
    return { bucket, group, available, checked };
  }).filter(({ group }) => group.length > 0);
  const current = groups.find(g => g.bucket === category) ?? groups[0];
  return current ? { groups, current, selection } : null;
}

type Picker = NonNullable<ReturnType<typeof getMigrationPicker>>;

export function MigrationSelection({ picker, selected }: { picker: Picker; selected: LocalMigrationItem[] }) {
  const { available, checked } = picker.current;
  const allChecked = available.length > 0 && checked === available.length;
  return (
    <div className="om-mig-summary">
      <label className="om-mig-select-all">
        <Checkbox roundedCheck checked={allChecked} mixed={checked > 0 && !allChecked}
          disabled={!available.length} onCheckedChange={value => picker.selection.update(available, value)} />
        全选本类
      </label>
      <span className="om-mig-muted" role="status">共选 <MigrationCounts items={selected} /></span>
    </div>
  );
}

export function MigrationPicker({ picker, onChange }: { picker: Picker; onChange: (category: string) => void }) {
  const { groups, current, selection } = picker;
  return (
    <Tabs className="om-mig-picker" value={current.bucket} onValueChange={value => onChange(String(value))}>
      <TabsList aria-label="导入内容分类" className="om-mig-tabs">
        {groups.map(({ bucket, available, checked }) => (
          <Tab value={bucket} key={bucket} className="om-mig-tab">
            <strong>{groupNames[bucket]}</strong>
            <span>已选 {checked}/{available.length}</span>
          </Tab>
        ))}
      </TabsList>
      {current.bucket === 'archived' && (
        <p className="om-mig-hint om-mig-muted">可预览和下载，暂不支持在线编辑。</p>
      )}
      {groups.map(({ bucket, group }) => (
        <TabPanel key={bucket} value={bucket} keepMounted className="om-mig-panel">
          <div className="om-mig-group"><MigrationRows items={group} selection={selection} /></div>
        </TabPanel>
      ))}
    </Tabs>
  );
}
