import type { Modality } from '../../../shared/gateway';
import type { CreativeStudio } from '../../../shared/studio-catalog';

export const WORKSPACE_STUDIO_ICONS: Partial<Record<string, string>> = {
  ads: 'ads-studio-line',
  motion: 'film-ai-line',
  design: 'pencil-ruler-2-line',
};

/** Same studios, same order as the cloud sidebar. Design Studio stays routable but is not listed yet. */
export const SIDEBAR_STUDIO_ORDER: readonly string[] = [
  'ads',
  'motion',
  'game',
  'cinema',
  'shorts',
  'marketing',
  'explainer',
];

export const SIDEBAR_STUDIO_LABELS: Partial<Record<string, string>> = {
  ads: 'Marketing & Ads',
  motion: 'Motion Studio',
  design: 'Design Studio',
  game: 'Game Studio',
};

export const WORKSPACE_SIDEBAR_MEDIA_ORDER: readonly Modality[] = ['video', 'image', 'audio'];

export type WorkspaceStudioEntry = { kind: 'studio'; studio: CreativeStudio } | { kind: 'short-drama' };

export function buildWorkspaceStudioEntries(
  workspacePrimaryStudios: readonly CreativeStudio[],
  includeShortDrama: boolean,
): WorkspaceStudioEntry[] {
  const entries: WorkspaceStudioEntry[] = [];
  const adsStudio = workspacePrimaryStudios.find(studio => studio.id === 'ads');
  if (adsStudio) entries.push({ kind: 'studio', studio: adsStudio });
  if (includeShortDrama) entries.push({ kind: 'short-drama' });
  for (const studio of workspacePrimaryStudios) {
    if (studio.id !== 'ads') entries.push({ kind: 'studio', studio });
  }
  return entries;
}
