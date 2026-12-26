import { Badge } from 'open-design-ui-studio/badge';
import { Button } from 'open-design-ui-studio/button';
import { RiFilter3Line } from 'open-design-ui-studio/icons';
import { Popover, PopoverContent, PopoverTrigger } from 'open-design-ui-studio/popover';
import { useI18n } from '../i18n/I18n';

export type DateFilter = 'all' | 'today' | '7d' | '30d';
export type RatioFilter = 'all' | '1:1' | '16:9' | '9:16' | '3:4';

export function GenerationHistoryFilters({
  availableFilterModels, modelFilter, dateFilter, ratioFilter, activeFilterCount,
  setModelFilter, setDateFilter, setRatioFilter, resetLocalFilters,
}: {
  availableFilterModels: readonly string[];
  modelFilter: string;
  dateFilter: DateFilter;
  ratioFilter: RatioFilter;
  activeFilterCount: number;
  setModelFilter: (value: string) => void;
  setDateFilter: (value: DateFilter) => void;
  setRatioFilter: (value: RatioFilter) => void;
  resetLocalFilters: () => void;
}) {
  const { t } = useI18n();
  return <Popover>
    <PopoverTrigger render={
      <Button variant={activeFilterCount ? 'secondary' : 'ghost'} aria-label={t('Filter')} icon={<RiFilter3Line size={16} />}>
        {t('Filter')}
        {activeFilterCount > 0 && <Badge size="sm" count={activeFilterCount} />}
      </Button>
    } />
    <PopoverContent data-odui-surface="studio" positionerClassName="z-200" side="bottom" align="end"
      aria-label={t('Filter')} initialFocus={false} className="om-gen-filter-popover">
      <div className="om-creation-row">
        <strong>{t('Filter')}</strong>
        {activeFilterCount > 0 && <Button variant="ghost" size="sm" onClick={resetLocalFilters}>{t('Reset')}</Button>}
      </div>
      {availableFilterModels.length > 0 && (
        <div className="om-gen-filter-group">
          <span className="text-step-12 text-(--od-muted)">{t('Generation model')}</span>
          <div className="om-option-pills" role="group" aria-label={t('Generation model')}>
            <Button variant={modelFilter === 'all' ? 'secondary' : 'ghost'} size="sm" aria-pressed={modelFilter === 'all'} onClick={() => setModelFilter('all')}>
              {t('All models')}
            </Button>
            {availableFilterModels.map(name => (
              <Button key={name} variant={modelFilter === name ? 'secondary' : 'ghost'} size="sm" aria-pressed={modelFilter === name} onClick={() => setModelFilter(name)}>
                {name}
              </Button>
            ))}
          </div>
        </div>
      )}
      <div className="om-gen-filter-group">
        <span className="text-step-12 text-(--od-muted)">{t('Date')}</span>
        <div className="om-option-pills" role="group" aria-label={t('Date')}>
          {([
            ['all', 'All time', undefined],
            ['today', 'Today', undefined],
            ['7d', 'Last 7 days', 'generations filter'],
            ['30d', 'Last 30 days', 'generations filter'],
          ] as const).map(([key, text, context]) => (
            <Button key={key} variant={dateFilter === key ? 'secondary' : 'ghost'} size="sm" aria-pressed={dateFilter === key} onClick={() => setDateFilter(key)}>
              {context ? t(text, undefined, context) : t(text)}
            </Button>
          ))}
        </div>
      </div>
      <div className="om-gen-filter-group">
        <span className="text-step-12 text-(--od-muted)">{t('Aspect ratio')}</span>
        <div className="om-option-pills" role="group" aria-label={t('Aspect ratio')}>
          {([
            ['all', 'All'],
            ['1:1', '1:1'],
            ['16:9', '16:9'],
            ['9:16', '9:16'],
            ['3:4', '3:4'],
          ] as const).map(([key, text]) => (
            <Button key={key} variant={ratioFilter === key ? 'secondary' : 'ghost'} size="sm" aria-pressed={ratioFilter === key} onClick={() => setRatioFilter(key)}>
              {key === 'all' ? t(text) : text}
            </Button>
          ))}
        </div>
      </div>
    </PopoverContent>
  </Popover>;
}
