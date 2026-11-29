import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useRef, useState, type WheelEvent } from 'react';
import { Tooltip } from '../components/ui/Tooltip';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import type { NextStepSuggestion } from './nextStepGraph';

export interface NextStepSuggestionsBarProps {
  suggestions: readonly NextStepSuggestion[];
  disabled?: boolean;
  onSelectQuery: (query: string, suggestion: NextStepSuggestion) => void;
}

export function NextStepSuggestionsBar({
  suggestions,
  disabled = false,
  onSelectQuery,
}: NextStepSuggestionsBarProps) {
  const { t } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const measureOverflow = useCallback(() => {
    const el = trackRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(maxScroll - el.scrollLeft > 2);
  }, []);

  useEffect(() => {
    measureOverflow();
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(measureOverflow) : null;
    const el = trackRef.current;
    if (!el || typeof ResizeObserver !== 'function') {
      return () => {
        if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      };
    }
    const observer = new ResizeObserver(measureOverflow);
    observer.observe(el);
    return () => {
      if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [suggestions, measureOverflow]);

  const scrollByDirection = (direction: -1 | 1) => {
    const el = trackRef.current;
    if (!el) return;
    const step = Math.max(180, Math.round(el.clientWidth * 0.65)) * direction;
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: step, behavior: 'smooth' });
    } else {
      el.scrollLeft += step;
    }
    requestAnimationFrame(measureOverflow);
  };

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    const el = trackRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
      event.preventDefault();
      el.scrollLeft += event.deltaY;
      measureOverflow();
    }
  };

  if (suggestions.length === 0) return null;

  return (
    <div
      className="om-sa-next-steps"
      role="region"
      aria-label={t('Next step suggestions')}
      data-fade-left={canScrollLeft || undefined}
      data-fade-right={canScrollRight || undefined}
    >
      {canScrollLeft && (
        <IconButton
          variant="plain"
          type="button"
          className="om-sa-next-steps-arrow om-sa-next-steps-arrow-left"
          aria-label={t('Scroll suggestions left')}
          onClick={() => scrollByDirection(-1)}
          icon={<RemixIcon name="arrow-left-s-line" size={14} />}
        />
      )}

      <div
        ref={trackRef}
        className="om-sa-next-steps-track"
        onScroll={measureOverflow}
        onWheel={handleWheel}
      >
        {suggestions.map(item => (
          <Tooltip key={item.id} label={item.label} description={item.query} delay={300}>
            <Button
              variant="plain"
              type="button"
              className="om-sa-next-steps-pill"
              data-primary={item.primary || undefined}
              data-tone={item.tone}
              data-node-id={item.nodeId}
              disabled={disabled}
              onClick={() => onSelectQuery(item.query, item)}
            >
              <RemixIcon name={item.icon} size={13} />
              <span>{item.label}</span>
              <RemixIcon name="arrow-right-line" size={12} className="om-sa-next-steps-pill-arrow" />
            </Button>
          </Tooltip>
        ))}
      </div>

      {canScrollRight && (
        <IconButton
          variant="plain"
          type="button"
          className="om-sa-next-steps-arrow om-sa-next-steps-arrow-right"
          aria-label={t('Scroll suggestions right')}
          onClick={() => scrollByDirection(1)}
          icon={<RemixIcon name="arrow-right-s-line" size={14} />}
        />
      )}
    </div>
  );
}
