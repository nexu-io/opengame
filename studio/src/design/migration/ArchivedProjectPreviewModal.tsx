import { Dialog } from '@base-ui/react/dialog';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { RemixIcon } from '../../../../packages/design-system/react/RemixIcons';
import type { MigratedCloudItem } from './migrationAdapter';
import './migration.css';

export interface ArchivedProjectPreviewModalProps {
  item: MigratedCloudItem | null;
  onClose: () => void;
  onDownloadRaw: (item: MigratedCloudItem) => void;
}

export function ArchivedProjectPreviewModal({
  item,
  onClose,
  onDownloadRaw,
}: ArchivedProjectPreviewModalProps) {
  return (
    <Dialog.Root open={Boolean(item)} onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="om-mig-backdrop" />
        <Dialog.Popup className="om-mig-popup">
          <div className="om-mig-header">
            <div className="om-mig-header-main">
              <Dialog.Title className="om-mig-title">
                {item?.title ?? '云端备份预览'}
              </Dialog.Title>
              <span className="om-mig-muted">
                {item?.formatLabel} · 已保存在「{item?.workspaceName}」
              </span>
            </div>
            <IconButton
              aria-label="关闭"
              icon={<RemixIcon name="close-line" size={16} />}
              onClick={onClose}
            />
          </div>

          <div className="om-mig-body">
            <div className="om-mig-card-notice">
              <strong className="om-mig-section-title">仅备份原文件，暂不支持在线编辑</strong>
              <p className="om-mig-muted" style={{ margin: 0 }}>
                如需继续编辑，可以在桌面端打开原文件。
              </p>
            </div>

            <div className="om-mig-archive-stage">
              <RemixIcon name="image-line" size={28} />
              <strong>预览示例</strong>
              <span className="om-mig-muted">
                文件来源：{item?.sourceLabel} · 导入时间：{item?.migratedAt}
              </span>
            </div>
          </div>

          <div className="om-mig-footer">
            <span className="om-mig-muted">演示模式 · 不会下载真实文件</span>
            <div className="om-mig-footer-actions">
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                关闭
              </Button>
              {item && (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  icon={<RemixIcon name="download-2-line" size={14} />}
                  onClick={() => onDownloadRaw(item)}
                >
                  下载原始文件
                </Button>
              )}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
