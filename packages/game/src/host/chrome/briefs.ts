import href from "../../../../../shared/community-game-briefs.json?url&no-inline";
import type { GameHost } from "../types.ts";

// Community prompts are immutable release data, shared by all accounts.
// Load the exact JSON before importing the synchronous community card builder.
const briefs: Record<string, unknown> = Object.create(null);
export default briefs;

async function loadCommunityBriefs(host: Pick<GameHost, "api" | "signal">) {
  if (Object.keys(briefs).length) return;
  const response = await host.api.request(new URL(href, import.meta.url), {
    credentials: "omit", redirect: "error", signal: host.signal,
  });
  if (!response.ok) throw new Error("Failed to load templates");
  const data = await response.json();
  host.signal.throwIfAborted();
  if (!data || typeof data !== "object" || Array.isArray(data) || !Object.keys(data).length) {
    throw new Error("Invalid community template catalog");
  }
  Object.assign(briefs, data);
}

export async function loadGameWorkspace<T>(host: Pick<GameHost, "api" | "signal">, load: () => Promise<T>) {
  await loadCommunityBriefs(host);
  host.signal.throwIfAborted();
  return load();
}
