import { isMediaArtifact } from './assetPresentation';
import { artifactCanonicalAddress, type SuperAgentArtifact } from '../../../shared/super-agent';

export const INTERNAL_ARTIFACT_ADDRESS = /^(?:design|motion|game|export|asset|brand|catalog):\/\//i;

export function normalizeBrowserAddress(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  let candidate: string | null = null;
  if (/^https?:\/\//i.test(trimmed)) {
    candidate = trimmed;
  } else if (/^0\.0\.0\.0(?::\d+)?(?:\/.*)?$/.test(trimmed)) {
    candidate = `http://127.0.0.1${trimmed.slice('0.0.0.0'.length)}`;
  } else if (/^localhost(?::\d+)?(?:\/.*)?$/i.test(trimmed) || /^127\.0\.0\.1(?::\d+)?(?:\/.*)?$/.test(trimmed)) {
    candidate = `http://${trimmed}`;
  } else if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/i.test(trimmed)) {
    candidate = `https://${trimmed}`;
  }
  if (!candidate) return null;
  if (!URL.canParse(candidate)) return null;
  const parsed = new URL(candidate);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed.hostname ? candidate : null;
}

export function artifactAddressDisplay(artifact: SuperAgentArtifact): string {
  if (artifact.kind === 'game-project') {
    if (!artifact.projectId && artifact.url && /^https?:\/\//i.test(artifact.url)) {
      try {
        return new URL(artifact.url).host;
      } catch {
        return artifact.title;
      }
    }
    return artifact.title;
  }
  if (
    artifact.kind === 'design-project'
    || artifact.kind === 'motion-project'
    || artifact.kind === 'motion-export'
    || isMediaArtifact(artifact.kind)
    || artifact.kind === 'brand-kit'
  ) {
    return artifact.title;
  }
  return artifactCanonicalAddress(artifact);
}
export function searchWebUrl(query: string): string {
  return `https://www.bing.com/search?q=${encodeURIComponent(query.trim())}`;
}
