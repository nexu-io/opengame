import { isElectronRenderer, useUnsentDraft } from '../utils/motionLane';
import type { AssetDraft } from './AssetComposer';

export type AssetInput = Pick<AssetDraft, 'prompt' | 'references'> & { jobId?: string };

export function submittedInput({ prompt, references }: AssetDraft, jobId: string): AssetInput {
  return { prompt, references, jobId };
}

export function useAssetInput({ prompt, references, cleanInput }: AssetDraft, pending = false) {
  // Reference edits replace the array. Model and parameter changes keep it intact.
  const changed = prompt !== cleanInput?.prompt || references !== cleanInput?.references;
  useUnsentDraft(pending || (changed && Boolean(prompt.trim() || references.length)));
  // A successful generation retains the prompt for reuse. Start a fresh editor
  // so Electron's fallback edit tracker no longer sees the submitted field.
  return isElectronRenderer() ? cleanInput?.jobId : undefined;
}
