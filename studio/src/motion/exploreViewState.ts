import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { SkillCategory } from './skillCatalog';
import type { ExploreTemplateFilter } from './ExploreTemplates';
import type { TemplateCollection } from './workspacePageRouting';

const MAX_SAVED_SCROLL_KEYS = 8;

export type ExploreViewState = {
  templateFilter?: ExploreTemplateFilter;
  skillFilter?: SkillCategory | 'all';
  scrollTopByKey?: Map<string, number>;
};

export function useExploreShelfFilters(
  viewStateRef: RefObject<ExploreViewState> | undefined,
  initialTemplateCollection?: TemplateCollection | null,
) {
  const [templateFilter, setTemplateFilterState] = useState<ExploreTemplateFilter>(
    () => initialTemplateCollection ?? viewStateRef?.current.templateFilter ?? 'all',
  );
  const [skillFilter, setSkillFilterState] = useState<SkillCategory | 'all'>(
    () => viewStateRef?.current.skillFilter ?? 'all',
  );

  const setTemplateFilter = useCallback((next: ExploreTemplateFilter) => {
    if (viewStateRef) viewStateRef.current.templateFilter = next;
    setTemplateFilterState(next);
  }, [viewStateRef]);

  const setSkillFilter = useCallback((next: SkillCategory | 'all') => {
    if (viewStateRef) viewStateRef.current.skillFilter = next;
    setSkillFilterState(next);
  }, [viewStateRef]);

  return { templateFilter, setTemplateFilter, skillFilter, setSkillFilter };
}

export function useExploreScrollRestore(
  viewStateRef: RefObject<ExploreViewState> | undefined,
  scrollKey: string,
) {
  const elementRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const el = elementRef.current;
    const state = viewStateRef?.current;
    if (!el || !state) return;
    const saved = state.scrollTopByKey?.get(scrollKey);
    if (typeof saved === 'number' && saved > 0) {
      el.scrollTop = saved;
    }
    return () => {
      const store = (state.scrollTopByKey ??= new Map());
      if (el.scrollTop > 0) {
        store.delete(scrollKey);
        store.set(scrollKey, el.scrollTop);
        while (store.size > MAX_SAVED_SCROLL_KEYS) {
          const oldest = store.keys().next().value;
          if (oldest !== undefined) store.delete(oldest);
        }
      } else {
        store.delete(scrollKey);
      }
    };
  }, [viewStateRef, scrollKey]);

  return elementRef;
}
