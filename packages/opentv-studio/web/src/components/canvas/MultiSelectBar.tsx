import React from 'react';
import RiCarouselView from 'open-design-ui/icons/carousel-view';
import RiAlignItemLeftLine from 'open-design-ui/icons/align-item-left-line';
import RiAlignItemTopLine from 'open-design-ui/icons/align-item-top-line';
import RiAlignItemVerticalCenterLine from 'open-design-ui/icons/align-item-vertical-center-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiDeleteBinLine from 'open-design-ui/icons/delete-bin-line';
import RiPlayLine from 'open-design-ui/icons/play-line';
import { DuplicateIcon } from '@/components/common/ToolIcons';
import { Button } from 'open-design-ui/button';
import { Divider } from 'open-design-ui/divider';
import { IconButton } from 'open-design-ui/icon-button';
import type { AlignMode } from '@shared/canvas-graph';

export interface MultiSelectBarProps {
  selectedCount: number;
  isZh: boolean;
  runDisabledReason?: string;
  onAlign: (mode: AlignMode) => void;
  onRunSelected: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onClearSelection: () => void;
}

export const MultiSelectBar: React.FC<MultiSelectBarProps> = ({
  selectedCount,
  isZh,
  runDisabledReason,
  onAlign,
  onRunSelected,
  onDuplicateSelected,
  onDeleteSelected,
  onClearSelection,
}) => {
  if (selectedCount <= 1) return null;

  return (
    <div
      className="otv-multiselect-bar nowheel"
      role="toolbar"
      aria-label={isZh ? '多选节点操作栏' : 'Multi-select node actions'}
    >
      <span className="otv-multiselect-badge">
        {isZh ? `已选 ${selectedCount} 个节点` : `${selectedCount} selected`}
      </span>

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '左对齐' : 'Align Left'}
        aria-label={isZh ? '左对齐' : 'Align Left'}
        icon={<RiAlignItemLeftLine size={14} aria-hidden="true" />}
        onClick={() => onAlign('left')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '顶对齐' : 'Align Top'}
        aria-label={isZh ? '顶对齐' : 'Align Top'}
        icon={<RiAlignItemTopLine size={14} aria-hidden="true" />}
        onClick={() => onAlign('top')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '垂直居中对齐' : 'Center Vertically'}
        aria-label={isZh ? '垂直居中对齐' : 'Center Vertically'}
        icon={<RiAlignItemVerticalCenterLine size={14} aria-hidden="true" />}
        onClick={() => onAlign('center-y')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '水平等距分布' : 'Distribute Horizontally'}
        aria-label={isZh ? '水平等距分布' : 'Distribute Horizontally'}
        icon={<RiCarouselView size={14} aria-hidden="true" />}
        onClick={() => onAlign('distribute-x')}
      />

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <Button
        type="button"
        variant="primary"
        size="xs"
        icon={<RiPlayLine size={12} aria-hidden="true" />}
        disabled={Boolean(runDisabledReason)}
        onClick={onRunSelected}
        title={runDisabledReason ?? (isZh ? '按顺序批量运行所选节点' : 'Run selected nodes in order')}
      >
        <span>{isZh ? '批量运行' : 'Run Selected'}</span>
      </Button>

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '复制所选节点 (⌘D)' : 'Duplicate Selected (⌘D)'}
        aria-label={isZh ? '复制所选节点' : 'Duplicate Selected'}
        icon={<DuplicateIcon size={14} aria-hidden="true" />}
        onClick={onDuplicateSelected}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        className="otv-multiselect-danger"
        title={isZh ? '删除所选节点 (Del)' : 'Delete Selected (Del)'}
        aria-label={isZh ? '删除所选节点' : 'Delete Selected'}
        icon={<RiDeleteBinLine size={14} aria-hidden="true" />}
        onClick={onDeleteSelected}
      />

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '取消多选' : 'Clear Selection'}
        aria-label={isZh ? '取消多选' : 'Clear Selection'}
        icon={<RiCloseLine size={14} aria-hidden="true" />}
        onClick={onClearSelection}
      />
    </div>
  );
};
