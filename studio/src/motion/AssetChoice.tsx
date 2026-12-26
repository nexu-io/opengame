import { useRef, type ReactNode } from 'react';
import { Button } from 'open-design-ui-studio/button';
import { cn } from 'open-design-ui-studio/cn';
import { Dropdown, DropdownTrigger, DropdownContent, DropdownGroup, DropdownGroupLabel, DropdownRadioGroup, DropdownRadioItem } from 'open-design-ui-studio/dropdown';
import { RiArrowDownSLine } from 'open-design-ui-studio/icons';

export function AssetChoice({ label, value, options, disabled, popupClassName, fullWidth, groupLabel, onCommit }: {
  label: string;
  value: string;
  options: readonly { value: string; label: string; icon?: ReactNode; description?: string; disabled?: boolean }[];
  disabled?: boolean;
  popupClassName?: string;
  fullWidth?: boolean;
  groupLabel?: string;
  onCommit: (value: string) => void;
}) {
  const selected = options.find(option => option.value === value);
  const checkedItem = useRef<HTMLDivElement>(null);
  return <Dropdown modal={false} onOpenChangeComplete={open => {
    if (open) checkedItem.current?.scrollIntoView?.({ block: 'nearest' });
  }}>
    <DropdownTrigger disabled={disabled} render={
      <Button variant="secondary" icon={selected?.icon} aria-label={label} className={cn('min-w-0 max-w-full', fullWidth && 'w-full justify-start')}>
        <span className={cn('truncate', fullWidth && 'flex-1 text-start')}>{selected?.label}</span>
        <RiArrowDownSLine size={14} />
      </Button>
    } />
    <DropdownContent data-odui-surface="studio" positionerClassName="z-200" aria-label={label} align="start"
      className={cn('max-w-(--available-width) max-h-[min(var(--available-height),calc(8*var(--od-option-height)+var(--od-space-16)))] overflow-y-auto overscroll-contain scroll-py-1', popupClassName)}>
      <DropdownGroup>
        {groupLabel && <DropdownGroupLabel>{groupLabel}</DropdownGroupLabel>}
        <DropdownRadioGroup value={value} onValueChange={next => onCommit(String(next))}>
          {options.map(option => <DropdownRadioItem key={option.value} value={option.value} disabled={option.disabled}
            ref={option === selected ? checkedItem : undefined} icon={option.icon} label={option.label} closeOnClick className="[&>span]:min-w-0"
            title={option.description ? `${option.label} · ${option.description}` : option.label}>
            <span className="flex items-center justify-between gap-2">
              <span className="truncate">{option.label}</span>
              {option.description && <span className="max-w-1/2 truncate text-step-12 text-(--od-muted)">{option.description}</span>}
            </span>
          </DropdownRadioItem>)}
        </DropdownRadioGroup>
      </DropdownGroup>
    </DropdownContent>
  </Dropdown>;
}
