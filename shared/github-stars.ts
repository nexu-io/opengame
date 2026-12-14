export const OPENGAME_REPOSITORY_SLUG = 'nexu-io/opengame';
export const OPENGAME_GITHUB_REPOSITORY = `https://github.com/${OPENGAME_REPOSITORY_SLUG}`;
export const GITHUB_STARS_API_ROUTE = 'github-stars';
export const GITHUB_STARS_API_PATH = `/motion-api/${GITHUB_STARS_API_ROUTE}`;

/**
 * Last verified count, shown while GitHub cannot answer. Anonymous api.github.com calls share 60 per hour per IP,
 * so offices and NATs behind one address often get 403; the count must not disappear from the header then.
 */
export const OPENGAME_STARS_SNAPSHOT = { count: 6144, verifiedAt: '2026-12-08T08:55:00Z' } as const;
