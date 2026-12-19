import { confirmNavigation } from '../../../packages/opendesign-studio/src/router';

export function allowViewerChange(activeId: string, nextId?: string, closingId?: string): boolean {
  if (closingId) return confirmNavigation(closingId === activeId);
  return activeId === nextId || confirmNavigation();
}
