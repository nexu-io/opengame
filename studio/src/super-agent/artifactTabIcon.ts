import type { SuperAgentArtifactKind } from '../../../shared/super-agent';
import { fileAttachmentIcon } from './ResourcePickerDialog';

export function artifactTabIcon(kind: SuperAgentArtifactKind, filePath?: string, mimeType?: string): string {
  switch (kind) {
    case 'design-project':
      return 'layout-line';
    case 'motion-project':
      return 'movie-line';
    case 'motion-export':
      return 'clapperboard-line';
    case 'asset-image':
      return 'image-line';
    case 'asset-3d':
    case 'model-catalog':
      return 'stack-line';
    case 'asset-video':
      return 'film-line';
    case 'asset-audio':
      return 'music-2-line';
    case 'brand-kit':
      return 'palette-line';
    case 'game-project':
      return 'gamepad-line';
    case 'workspace-file':
      return fileAttachmentIcon(filePath, mimeType);
    case 'web':
      return 'global-line';
    default:
      return 'file-line';
  }
}
