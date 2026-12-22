import { IconButton } from 'open-design-ui/icon-button';
import { useRef } from 'react';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';

export function GallerySearchField({ label, value, onChange, className = '' }: { label: string; value: string; onChange: (value: string) => void; className?: string }) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return <div className={`om-field om-search-field ${className}`}>
    <RemixIcon name="search-line" size={16} />
    <input ref={input} type="search" aria-label={label} placeholder={label} value={value} maxLength={200} onChange={event => onChange(event.target.value)} />
    {value && <IconButton variant="plain" type="button" className="om-nav-item om-search-clear" aria-label={t('Clear search')} title={t('Clear search')} onClick={() => { onChange(''); input.current?.focus(); }} icon={<RemixIcon name="close-line" size={14} />} />}
  </div>;
}
