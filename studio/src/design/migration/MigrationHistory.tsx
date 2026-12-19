import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import { RemixIcon } from '../../../../packages/design-system/react/RemixIcons';
import { ArchivedProjectPreviewModal } from './ArchivedProjectPreviewModal';
import type { CloudMigrationAdapter, MigratedCloudItem, MigrationBatch } from './migrationAdapter';

interface Props {
  batch: MigrationBatch;
  adapter: CloudMigrationAdapter;
  onDelete: () => void;
  onNotify: (message: string, variant?: 'info' | 'error') => void;
}

export function MigrationHistory({ batch, adapter, onDelete, onNotify }: Props) {
  const [preview, setPreview] = useState<MigratedCloudItem | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const { items, workspace, account } = batch;

  async function manage(action: 'visibility' | 'disconnect' | 'delete') {
    if (busy) return;
    setBusy(true);
    try {
      if (action === 'visibility') {
        await adapter.setLocalSoftHide(!hidden);
        setHidden(!hidden);
      } else if (action === 'disconnect') {
        await adapter.revokeUploadAuth();
        setDisconnected(true);
      } else {
        await adapter.deleteCloudCopies(items.map(item => item.id));
        onDelete();
        onNotify('已移除这批演示副本，本地原件未改动');
      }
    } catch {
      onNotify('操作未完成，请重试', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="om-mig-history">
      <div className="om-mig-pair">
        <strong>{workspace.name} · {account}</strong>
        <span className="om-mig-muted">{items[0].migratedAt} · 已导入 {items.length} 项</span>
      </div>
      {items.map(item => (
        <div key={item.id} className="om-mig-row">
          <RemixIcon name={item.editable ? 'file-code-line' : 'folder-line'} size={16} />
          <span className="om-mig-item-copy">
            <span>{item.title}</span>
            <span className="om-mig-muted">{item.editable ? '可在线编辑' : '已备份'} · {item.formatLabel}</span>
          </span>
          {item.editable
            ? <Button type="button" size="sm" variant="ghost" onClick={() => onNotify('演示模式下不会打开真实项目')}>打开编辑</Button>
            : <Button type="button" size="sm" variant="ghost" onClick={() => setPreview(item)}>预览与下载</Button>}
          {item.sharedByTeam && item.editable && (
            <Button type="button" size="sm" variant="ghost" onClick={() => onNotify('演示模式下不会创建真实副本')}>复制到个人空间</Button>
          )}
        </div>
      ))}
      {!batch.partial && (
        <details className="om-mig-disclosure" onToggle={event => { if (!event.currentTarget.open) setConfirmDelete(false); }}>
          <summary>管理本次导入</summary>
          <div className="om-mig-pair">
            <span>桌面端列表中的项目{hidden ? '已隐藏' : '正常显示'}，原文件保留。</span>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void manage('visibility')}>{hidden ? '恢复显示' : '隐藏这些项目'}</Button>
          </div>
          <div className="om-mig-pair">
            <span>{disconnected ? '已停止后续上传。' : '断开后停止后续上传，已导入的项目会保留。'}</span>
            {!disconnected && <Button type="button" variant="ghost" disabled={busy} onClick={() => void manage('disconnect')}>断开连接</Button>}
          </div>
          {confirmDelete ? (
            <div role="alert" className="om-mig-pair">
              <span>删除「{workspace.name}」中本次导入的 {items.length} 个副本？这会移除本次记录，不影响本地原件。</span>
              <div className="om-mig-footer-actions">
                <Button type="button" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>取消</Button>
                <Button type="button" variant="danger" disabled={busy} onClick={() => void manage('delete')}>确认删除副本</Button>
              </div>
            </div>
          ) : <Button type="button" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(true)}>删除本次导入的副本</Button>}
        </details>
      )}
      <ArchivedProjectPreviewModal item={preview} onClose={() => setPreview(null)}
        onDownloadRaw={() => onNotify('演示模式下不会下载真实文件')} />
    </article>
  );
}
