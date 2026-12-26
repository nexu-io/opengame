// Keep this module independent of the catalog: the browser installs URL translation before loading Studio.
export const specialtyStudios = ['game', 'shorts', 'marketing', 'ads', 'explainer', '3d', 'tv'] as const;
const studios = new Set<string>([...specialtyStudios, 'motion', 'cinema', 'design', 'sound', 'audio']);

export function isStudioHome(path: string): boolean {
  return /^\/[^/]+\/?$/.test(path) && studios.has(path.split('/')[1]);
}

export const mergedMotionHome = '/motion/';
export const mergedMotionTemplates = '/motion/templates/';

export function isMotionHome(pathname: string): boolean {
  return pathname === '/motion' || pathname === mergedMotionHome;
}

export function isLegacyStudioEntry(pathname: string): boolean {
  return /^\/(?:studios\/tv(?:\/|$)|agent\/?$)/.test(pathname);
}

/** Keep unrelated parameters byte-for-byte, including repeated keys and encoded tracking values. */
function motionAgentPath(input: string): string {
  const [beforeHash] = input.split('#', 1);
  const search = beforeHash.slice(beforeHash.indexOf('?') + 1);
  if (new URLSearchParams(search).get('mode') !== 'motion') return input;
  const rest = search.split('&').filter(part => !new URLSearchParams(part).has('mode')).join('&');
  return mergedMotionHome + (rest ? '?' + rest : '') + input.slice(beforeHash.length);
}

/** Page-prefix-relative URLs only. Leave protocol /mcp and unrelated site pages alone. */
export function mergedStudioPath(input: string): string {
  const [path] = input.split(/[?#]/, 1);
  const rest = input.slice(path.length);
  if (/^\/agent\/?$/.test(path) && rest.startsWith('?')) return motionAgentPath(input);
  if (path === '/motion/templates') return mergedMotionTemplates + rest;
  if (/^\/mcp-setup\/?$/.test(path)) return '/mcp/' + rest;
  const match = /^\/(?:studios\/)?([^/]+)(\/.*)?$/.exec(path);
  if (!match || !studios.has(match[1])) return input;
  return '/' + match[1] + (match[2] || '/') + rest;
}

/** Translate a merged document back to the existing workspace and server route vocabulary. */
export function internalStudioPath(input: string): string {
  if (/^\/mcp\/(?=[?#]|$)/.test(input)) return '/mcp-setup' + input.slice(5);
  const segment = input.split(/[/?#]/, 2)[1];
  if (specialtyStudios.some(id => id === segment)) {
    return '/studios' + input.replace(/^\/([^/?#]+)\/(?=[?#]|$)/, '/$1');
  }
  return input;
}
