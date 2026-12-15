import {
  V2_EVENT_SPECS, deterministicV2EventId, generateRandomUuid, sanitizeSearchQuery, sanitizeSnakeEnum, sanitizeV2EntityId,
  type V2ElementClickedProps, type V2ElementViewedProps, type V2FieldSpec,
  type V2SearchFinishedProps, type V2WorkLoadFinishedProps,
} from "../../../../../tracking/v2/contract.ts";
import { getGameHost } from "../binding.ts";
import { activeTracking, type gameEvents } from "./index.ts";

type Event = typeof gameEvents.v2[number];
type Context = { viewKey?: string; traceId?: string; studio?: string; workType?: string };

export const isTrackingV2Protocol = () => activeTracking()?.protocol === "v2";

export function getV2ActivePageContext() {
  if (!isTrackingV2Protocol()) return null;
  const { route, basePath } = getGameHost();
  const url = route.current();
  if (url.pathname !== basePath && !url.pathname.startsWith(basePath + "/")) return null;
  const query = url.searchParams;
  const game = { studio: "game", workType: "game" } as const;
  if (query.get("chat")) return { ...game, page: "chat", scene: "game" } as const;
  if (sanitizeV2EntityId(query.get("game") || query.get("id"))) return { ...game, page: "work_detail", scene: "game" } as const;
  const view = query.get("view");
  return { ...game, page: "studio", scene: view === "news" ? "community" : view === "templates" ? "templates" : "game" } as const;
}

export function readV2ShareReferral(): { refShareId?: string } {
  const active = activeTracking();
  if (active?.protocol !== "v2") return {};
  try {
    // Business requests bypass tracking@1. Require current permission even for URL referrals.
    const attribution = active.readAttribution?.();
    if (attribution?.enabled !== true) return {};
    const query = getGameHost().route.current().searchParams.get("od_ref_share");
    for (const candidate of [query, attribution.lastTouch?.ref_share_id, attribution.firstTouch?.ref_share_id]) {
      const refShareId = sanitizeV2EntityId(candidate);
      if (refShareId) return { refShareId };
    }
  } catch {
    // fail-open: Unavailable attribution must not block creating or remixing a game.
  }
  return {};
}

function cleanField(rule: V2FieldSpec, value: unknown) {
  if (rule.type === "integer") {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= (rule.min ?? 0) ? value : undefined;
  }
  if (rule.type === "boolean") return typeof value === "boolean" ? value : undefined;
  if (typeof value !== "string") return;
  if (rule.allowFreeText) return sanitizeSearchQuery(value) || undefined;
  if (rule.type === "string") return sanitizeV2EntityId(value);
  if (rule.open_enum) return sanitizeSnakeEnum(value);
  if (rule.enumValues?.includes(value)) return value;
}

function record(event: Event, props: object, context?: Context) {
  const active = activeTracking();
  if (active?.protocol !== "v2") return "disabled";
  const fields: Record<string, string | boolean | number> = { studio: "game", work_type: "game" };
  for (const [key, rule] of Object.entries(V2_EVENT_SPECS[event].fields)) {
    const value = cleanField(rule, (props as Record<string, unknown>)[key]);
    if (value !== undefined) fields[key] = value;
    else if (rule.required) return "invalid";
  }
  if (fields.page && !fields.scene) {
    const page = getV2ActivePageContext();
    if (page && page.page === fields.page) fields.scene = page.scene;
  }
  if (fields.hook_id) fields.entry_id ??= generateRandomUuid();
  if (event === "work_load_finished") {
    if (fields.load_scene === "share_page" && !fields.share_id) return "invalid";
    if (["gallery", "share_page"].includes(String(fields.load_scene)) && fields.is_owner_view === undefined) return "invalid";
    if (fields.outcome === "failure" && (!fields.failure_code || !fields.failure_category)) return "invalid";
    fields.trace_id = sanitizeV2EntityId(context?.traceId) ?? fields.load_id;
  }

  let key: string | undefined;
  if (event === "search_finished" || event === "work_load_finished") {
    const id = event === "search_finished" ? fields.search_id : fields.load_id;
    if (typeof id !== "string") return "invalid";
    key = deterministicV2EventId(event, id);
    fields.event_id = key;
  }
  if (event === "element_viewed") key = JSON.stringify([
    event, fields.page, fields.scene, fields.area, fields.element, fields.hook_id,
    fields.work_id, fields.template_id, fields.share_id, sanitizeSnakeEnum(context?.viewKey?.replaceAll(":", "_")),
  ]);
  // Reserve synchronously, then release on opt-out or failed admission. Clicks can repeat.
  const { seen, tracking } = active;
  if (key && seen.has(key)) return "duplicate";
  if (key) seen.add(key);
  void tracking.track(event, fields).then(receipt => {
    if (key && receipt !== "queued" && receipt !== "duplicate") seen.delete(key);
  }, () => {
    if (key) seen.delete(key);
  });
  return "queued";
}

const duration = (value: number) => Math.max(0, Math.min(86_400_000, Math.round(value)));
export const trackV2ElementClicked = (props: V2ElementClickedProps, ctx?: Context) => record("element_clicked", props, ctx);
export const trackV2ElementViewed = (props: V2ElementViewedProps, ctx?: Context) => record("element_viewed", props, ctx);
export const trackV2SearchFinished = (props: V2SearchFinishedProps, ctx?: Context) =>
  record("search_finished", { ...props, duration_ms: duration(props.duration_ms), result_count: Math.max(0, Math.round(props.result_count)) }, ctx);
export const trackV2WorkLoadFinished = (props: V2WorkLoadFinishedProps, ctx?: Context) =>
  record("work_load_finished", { ...props, duration_ms: duration(props.duration_ms) }, ctx);
