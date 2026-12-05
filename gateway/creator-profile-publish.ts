/**
 * Renders a self-contained public HTML Creator Profile page ready for OpenDesign Cloud publishing
 * via `web-publish` (`targetKind: 'html'`, `targetId: 'creator-profile-<username>'`).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GameProjects } from '../game-projects.ts';
import { gameGenreLabels, type GameCard } from '../shared/game-contract.ts';
import {
  CREATOR_USERNAME_PATTERN,
  parseCreatorProfilePublishId,
  type GameCreatorPersona,
} from '../shared/game-persona-contract.ts';
import { renderPixelAvatarSvg } from '../shared/game-pixel-sprites.ts';
import { currentProductId } from '../shared/product-identity.ts';
import type { WebPublishTarget } from '../shared/web-publish.ts';
import { communityAccountProfile, storeFor } from './game-community.ts';
import type { WebPublishService } from './web-publish.ts';
import {
  DEFAULT_SOCIAL_IMAGE_URL,
  escapeHtmlAttr,
  normalizeSafeOgImage,
  publishBrandName,
  sanitizeMetaText,
} from './web-publish-bundle.ts';

const MAX_INLINE_COVER_BYTES = 220 * 1024;
const MAX_INLINE_COVERS = 12;

const MIME_BY_EXT: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

const REGION_LABEL: Record<string, string> = {
  global: 'Global Web',
  cn: 'China Mini-Games',
  us: 'United States',
  'jp-kr': 'Japan & Korea',
  sea: 'Southeast Asia',
  eu: 'Europe',
  latam: 'Latin America',
};

function formatCompactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(value));
}

function fallbackCoverSvgDataUri(title: string, genreLabel: string): string {
  const safeTitle = escapeHtmlAttr(sanitizeMetaText(title, 36) || 'OpenGame');
  const safeGenre = escapeHtmlAttr(sanitizeMetaText(genreLabel, 24) || 'Game');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#172033"/><stop offset="100%" stop-color="#0f172a"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><rect x="28" y="28" width="120" height="30" rx="15" fill="#22c55e" fill-opacity="0.18"/><text x="44" y="48" font-family="system-ui,sans-serif" font-size="14" font-weight="600" fill="#4ade80">${safeGenre}</text><text x="320" y="196" text-anchor="middle" font-family="system-ui,sans-serif" font-size="28" font-weight="700" fill="#f8fafc">${safeTitle}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

async function resolvePublicGameCover(
  games: GameProjects,
  game: GameCard,
  inlineBudgetRemaining: { count: number },
): Promise<string> {
  const genreLabel = gameGenreLabels[game.genre] ?? game.genre;
  if (game.cover && /^https:\/\//i.test(game.cover)) {
    const safeHttps = normalizeSafeOgImage(game.cover);
    if (safeHttps) return safeHttps;
  }

  if (game.cover && inlineBudgetRemaining.count > 0) {
    let relPath: string | null = null;
    const playPrefix = `/api/games/${encodeURIComponent(game.id)}/play/`;
    const decodedPrefix = `/api/games/${game.id}/play/`;
    if (game.cover.startsWith(playPrefix)) {
      relPath = game.cover.slice(playPrefix.length);
    } else if (game.cover.startsWith(decodedPrefix)) {
      relPath = game.cover.slice(decodedPrefix.length);
    } else if (!/^(?:[a-z]+:|\/)/i.test(game.cover)) {
      relPath = game.cover;
    }

    if (relPath) {
      const cleanRel = relPath.split(/[?#]/, 1)[0];
      const ext = path.extname(cleanRel).toLowerCase();
      const mime = MIME_BY_EXT[ext];
      if (mime && !cleanRel.includes('..') && !path.isAbsolute(cleanRel)) {
        try {
          const { dir } = await games.locate(game.id, true);
          const resolved = path.resolve(dir, cleanRel);
          if (resolved.startsWith(path.resolve(dir) + path.sep)) {
            const bytes = await readFile(resolved);
            if (bytes.byteLength > 0 && bytes.byteLength <= MAX_INLINE_COVER_BYTES) {
              inlineBudgetRemaining.count -= 1;
              return `data:${mime};base64,${bytes.toString('base64')}`;
            }
          }
        } catch {
          // Fall back to SVG cover placeholder if missing or unreadable.
        }
      }
    }
  }

  return fallbackCoverSvgDataUri(game.title, genreLabel);
}

export type CreatorProfileHtmlItem = {
  game: GameCard;
  coverSrc: string;
  playHref: string | null;
};

/** Render a standalone, self-contained HTML Creator Profile webpage. */
export function renderCreatorProfileHtml(options: {
  persona: GameCreatorPersona;
  username: string;
  items: CreatorProfileHtmlItem[];
  title?: string;
}): string {
  const { persona, username, items } = options;
  const brand = publishBrandName(currentProductId());
  const cleanName = sanitizeMetaText(options.title || persona.displayName, 80) || username;
  const cleanHandle = sanitizeMetaText(username, 40) || persona.username;
  const bio = sanitizeMetaText(persona.bio, 180) || `${cleanName} builds interactive web & mini-games on ${brand}.`;
  const pageTitle = `${cleanName} (@${cleanHandle}) · ${brand}`;
  const description = sanitizeMetaText(`${bio} (${items.length} games)`, 240);
  const firstHttpsCover = items
    .map(item => normalizeSafeOgImage(item.coverSrc))
    .find(Boolean) ?? DEFAULT_SOCIAL_IMAGE_URL;

  const totalPlays = items.reduce((sum, entry) => sum + Math.max(0, entry.game.plays || 0), 0);
  const liveCount = items.filter(entry => Boolean(entry.playHref)).length;
  const avatarSvg = renderPixelAvatarSvg(persona.avatarId, persona.avatarBackdrop, 88);

  const prefTags = [
    ...persona.genres.map(genre => gameGenreLabels[genre] ?? genre),
    ...persona.regions.map(region => REGION_LABEL[region] ?? region),
  ].slice(0, 8);

  const gameCardsHtml = items.length === 0
    ? `<div class="empty-state"><strong>No published games yet</strong><p>@${escapeHtmlAttr(cleanHandle)} is crafting new games in ${escapeHtmlAttr(brand)}.</p></div>`
    : `<div class="games-grid">${items.map(({ game, coverSrc, playHref }) => {
        const title = sanitizeMetaText(game.title, 80) || game.id;
        const desc = sanitizeMetaText(game.description, 140);
        const genre = gameGenreLabels[game.genre] ?? game.genre;
        const playsText = `${formatCompactCount(game.plays)} plays`;
        const cta = playHref
          ? `<a class="btn-play" href="${escapeHtmlAttr(playHref)}" target="_blank" rel="noopener noreferrer">Play now &#8599;</a>`
          : `<span class="badge-muted">In studio</span>`;
        return `<article class="game-card">
  <div class="cover-wrap">
    <img src="${escapeHtmlAttr(coverSrc)}" alt="${escapeHtmlAttr(title)}" loading="lazy" />
    <span class="genre-pill">${escapeHtmlAttr(genre)}</span>
  </div>
  <div class="card-body">
    <h3>${escapeHtmlAttr(title)}</h3>
    ${desc ? `<p class="card-desc">${escapeHtmlAttr(desc)}</p>` : ''}
    <div class="card-foot">
      <span class="plays-stat">${escapeHtmlAttr(playsText)}</span>
      ${cta}
    </div>
  </div>
</article>`;
      }).join('\n')}</div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${escapeHtmlAttr(pageTitle)}</title>
  <meta name="description" content="${escapeHtmlAttr(description)}" />
  <meta property="og:type" content="profile" />
  <meta property="og:site_name" content="${escapeHtmlAttr(brand)}" />
  <meta property="og:title" content="${escapeHtmlAttr(pageTitle)}" />
  <meta property="og:description" content="${escapeHtmlAttr(description)}" />
  <meta property="og:image" content="${escapeHtmlAttr(firstHttpsCover)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtmlAttr(pageTitle)}" />
  <meta name="twitter:description" content="${escapeHtmlAttr(description)}" />
  <meta name="twitter:image" content="${escapeHtmlAttr(firstHttpsCover)}" />
  <style>
    :root {
      color-scheme: dark light;
      --bg: #0f1115;
      --panel: #171a21;
      --inset: #20242e;
      --text: #e6e8ec;
      --strong: #ffffff;
      --muted: #98a2b3;
      --accent: #22c55e;
      --accent-ink: #07190e;
      --border: rgba(255, 255, 255, 0.08);
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f6f7f9;
        --panel: #ffffff;
        --inset: #eef1f5;
        --text: #1f2937;
        --strong: #0f172a;
        --muted: #64748b;
        --accent: #16a34a;
        --accent-ink: #ffffff;
        --border: rgba(15, 23, 42, 0.08);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .shell {
      max-width: 1080px;
      margin: 0 auto;
      padding: 36px 20px 56px;
      display: grid;
      gap: 24px;
    }
    .hero {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 20px;
      padding: 24px;
      border-radius: 20px;
      background: var(--panel);
      border: 1px solid var(--border);
    }
    .hero-avatar {
      flex-shrink: 0;
      line-height: 0;
    }
    .hero-meta {
      flex: 1 1 280px;
      min-width: 0;
      display: grid;
      gap: 8px;
    }
    .name-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    h1 {
      margin: 0;
      font-size: clamp(1.35rem, 2.5vw, 1.85rem);
      font-weight: 700;
      color: var(--strong);
      line-height: 1.2;
    }
    .handle-pill {
      display: inline-flex;
      align-items: center;
      padding: 3px 10px;
      border-radius: 999px;
      background: var(--inset);
      color: var(--muted);
      font-size: 0.85rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-weight: 600;
    }
    .bio {
      margin: 0;
      color: var(--muted);
      font-size: 0.95rem;
    }
    .stats {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      font-size: 0.85rem;
      color: var(--muted);
      font-weight: 500;
    }
    .tags {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .tag {
      padding: 3px 10px;
      border-radius: 999px;
      background: var(--inset);
      color: var(--text);
      font-size: 0.78rem;
      font-weight: 500;
    }
    .section-title {
      margin: 0;
      font-size: 0.95rem;
      font-weight: 600;
      color: var(--muted);
    }
    .games-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 16px;
    }
    @media (max-width: 860px) {
      .games-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 560px) {
      .games-grid { grid-template-columns: minmax(0, 1fr); }
      .hero { padding: 18px; }
    }
    .game-card {
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      overflow: hidden;
      background: var(--panel);
      border: 1px solid var(--border);
    }
    .cover-wrap {
      position: relative;
      aspect-ratio: 16 / 10;
      background: var(--inset);
      overflow: hidden;
    }
    .cover-wrap img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .genre-pill {
      position: absolute;
      left: 10px;
      top: 10px;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(15, 17, 21, 0.76);
      color: #f8fafc;
      font-size: 0.74rem;
      font-weight: 600;
    }
    .card-body {
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1;
    }
    .card-body h3 {
      margin: 0;
      font-size: 1rem;
      font-weight: 700;
      color: var(--strong);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .card-desc {
      margin: 0;
      font-size: 0.84rem;
      color: var(--muted);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      flex: 1;
    }
    .card-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding-top: 4px;
    }
    .plays-stat {
      font-size: 0.8rem;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }
    .btn-play {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 32px;
      padding: 0 14px;
      border-radius: 10px;
      background: var(--accent);
      color: var(--accent-ink);
      text-decoration: none;
      font-size: 0.82rem;
      font-weight: 700;
      white-space: nowrap;
    }
    .btn-play:hover { opacity: 0.92; }
    .badge-muted {
      display: inline-flex;
      align-items: center;
      height: 28px;
      padding: 0 10px;
      border-radius: 8px;
      background: var(--inset);
      color: var(--muted);
      font-size: 0.76rem;
      font-weight: 600;
    }
    .empty-state {
      padding: 40px 20px;
      border-radius: 16px;
      background: var(--panel);
      border: 1px solid var(--border);
      text-align: center;
      color: var(--muted);
    }
    .empty-state strong { color: var(--strong); display: block; margin-bottom: 6px; }
    footer {
      text-align: center;
      font-size: 0.82rem;
      color: var(--muted);
      padding-top: 8px;
    }
  </style>
</head>
<body>
  <main class="shell">
    <section class="hero" aria-label="Creator profile">
      <div class="hero-avatar">${avatarSvg}</div>
      <div class="hero-meta">
        <div class="name-row">
          <h1>${escapeHtmlAttr(cleanName)}</h1>
          <span class="handle-pill">@${escapeHtmlAttr(cleanHandle)}</span>
        </div>
        <p class="bio">${escapeHtmlAttr(bio)}</p>
        <div class="stats">
          <span>${escapeHtmlAttr(String(items.length))} games</span>
          <span>${escapeHtmlAttr(String(liveCount))} live playable</span>
          <span>${escapeHtmlAttr(formatCompactCount(totalPlays))} plays</span>
        </div>
        ${prefTags.length ? `<div class="tags">${prefTags.map(tag => `<span class="tag">${escapeHtmlAttr(tag)}</span>`).join('')}</div>` : ''}
      </div>
    </section>
    <h2 class="section-title">Games by @${escapeHtmlAttr(cleanHandle)}</h2>
    ${gameCardsHtml}
    <footer>Made with ${escapeHtmlAttr(brand)}</footer>
  </main>
</body>
</html>
`;
}

/**
 * Resolve a standalone public Creator Profile HTML publish target from workspace state,
 * ready for status/freshness checks (`readOnly=true`) or OpenDesign Cloud upload (`readOnly=false`).
 */
export async function resolveCreatorProfilePublishTarget(
  rootDir: string,
  targetId: string,
  readOnly: boolean,
  publishService: WebPublishService,
  titleOverride?: string,
): Promise<WebPublishTarget> {
  const username = parseCreatorProfilePublishId(targetId);
  if (!username || !CREATOR_USERNAME_PATTERN.test(username)) {
    throw new Error('INVALID_ARGUMENT: Invalid creator profile publish targetId');
  }

  const { viewerId, userName } = await communityAccountProfile(rootDir);
  const personaState = await storeFor(rootDir).getPersonaState(viewerId, userName);
  const persona = personaState.persona;

  const games = new GameProjects(rootDir);
  const catalog = await games.catalog().catch(() => ({ games: [] as GameCard[] }));
  const myGames = catalog.games.filter(game => game.source === 'mine');

  const publications = await publishService.listAll().catch(() => ({ accountSignedIn: false, publications: [] }));
  const liveGameUrls = new Map<string, string>();
  for (const pub of publications.publications) {
    if (pub.targetKind === 'game' && pub.status === 'published' && pub.url) {
      liveGameUrls.set(pub.targetId, pub.url);
    }
  }

  const inlineBudget = { count: MAX_INLINE_COVERS };
  const items: CreatorProfileHtmlItem[] = [];
  for (const game of myGames) {
    const coverSrc = await resolvePublicGameCover(games, game, inlineBudget);
    const playHref = liveGameUrls.get(game.id) ?? normalizeSafeOgImage(game.external?.url) ?? null;
    items.push({ game, coverSrc, playHref });
  }

  const effectiveHandle = persona.username || username;
  const html = renderCreatorProfileHtml({
    persona,
    username: effectiveHandle,
    items,
    title: titleOverride,
  });

  const sourceRevision = createHash('sha256').update(html, 'utf8').digest('hex').slice(0, 16);
  const profileDir = path.join(rootDir, 'web-publish-cache', 'profiles', username);
  const displayTitle = sanitizeMetaText(titleOverride || persona.displayName || effectiveHandle, 120);

  if (readOnly) {
    return {
      kind: 'html',
      id: targetId,
      title: `${displayTitle} (@${effectiveHandle})`,
      entryPath: 'index.html',
      sourceRevision,
      sourcePath: profileDir,
      virtualEntryHtml: html,
    };
  }

  await mkdir(profileDir, { recursive: true });
  await writeFile(path.join(profileDir, 'index.html'), html, 'utf8');
  return {
    kind: 'html',
    id: targetId,
    title: `${displayTitle} (@${effectiveHandle})`,
    entryPath: 'index.html',
    sourceRevision,
    sourcePath: profileDir,
  };
}
