import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { hostOk, validateManifest } from "@opendesignai/contracts";
import { build } from "vite";
import { deterministicV2EventId } from "../../../../../tracking/v2/contract.ts";
import manifest from "../../../open-design.json" with { type: "json" };
import { bindGameHost } from "../binding.ts";
import { createGameTracking, gameTrackingConfig } from "./index.ts";
import { send } from "./reporting.ts";
import * as v2 from "./trackingV2.ts";

function mount(t, protocol, api = { bindGameHost, createGameTracking }, readAttribution) {
  const controller = new AbortController();
  const { signal } = controller;
  const calls = [];
  const bridge = {
    accepted: true,
    async invoke(capability, method, params) {
      calls.push({ capability, method, ...params });
      return hostOk(method === "track" ? { accepted: this.accepted } : null);
    },
  };
  const tracking = api.createGameTracking({ bridge }, signal, protocol, readAttribution);
  const account = { owner: () => "player" };
  const basePath = "/fixture/game";
  const route = { current: () => new URL("https://example.test" + basePath + "?od_ref_share=link-1") };
  api.bindGameHost({ signal, tracking, account, route, basePath });
  const close = () => controller.abort();
  t.after(close);
  return { bridge, calls, close, tracking, account, route };
}

test("publish and game clicks use a single protocol through the mounted graph", async t => {
  const root = resolve(import.meta.dirname, "../../..");
  const dir = mkdtempSync(join(root, ".game-replay-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "entry.mjs");
  const attribution = join(dir, "attribution.mjs");
  writeFileSync(attribution, "export function rememberActiveTemplateAttribution() {}");
  writeFileSync(entry, `
    export { bindGameHost } from "../src/host/binding.ts";
    export { createGameTracking } from "../src/host/tracking/index.ts";
    export { reportGameClick, reportGameCreate } from "../../../studio/src/motion/game/gameTracking.ts";
    export const load = () => import("../../../studio/src/super-agent/gamePublish/gamePublishTracking.ts");
  `);
  const result = await build({
    configFile: join(root, "vite.config.ts"), logLevel: "silent",
    resolve: { alias: [{ find: /^\.\.\/entitlementAttribution$/, replacement: attribution }] },
    build: { lib: { entry }, outDir: dir, emptyOutDir: false, write: true },
  });
  const chunks = [result].flat().flatMap(build => build.output).filter(file => file.type === "chunk");
  assert.ok(chunks.some(file => file.isDynamicEntry));
  for (const file of chunks) {
    assert.doesNotMatch(file.code, /\/motion-api\/tracking|\blocalStorage\b|\bsessionStorage\b|document\.cookie/);
  }
  const api = await import(pathToFileURL(join(dir, chunks.find(file => file.isEntry).fileName)));
  for (const protocol of ["legacy", "v2"]) {
    const { calls, close, tracking } = mount(t, protocol, api);
    const { reportGamePublishClick } = await api.load();
    reportGamePublishClick("choose_platform", "itch");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].capability, "tracking@1");
    assert.equal(calls[0].method, "track");
    assert.equal(calls[0].event, protocol === "legacy" ? "ui_click" : "element_clicked");
    assert.equal(calls[0].properties.area, "game_publish");
    assert.equal(calls[0].properties[protocol === "legacy" ? "publish_platform" : "option_value"], "itch");
    assert.ok(!("product" in calls[0].properties));
    api.reportGameClick("game_leaderboard", "play_game", {
      id: "demo", source: "template", status: "ready", title: "private title", playUrl: "https://example.test",
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].properties.area, "game_leaderboard");
    for (const { properties } of calls) {
      if (protocol === "legacy") {
        assert.equal(properties.studio_id, "game");
      } else {
        assert.equal(properties.studio, "game");
        assert.equal(properties.work_type, "game");
        assert.ok(!("studio_id" in properties));
      }
    }
    assert.equal(calls[1].properties.element, "play");
    assert.doesNotMatch(JSON.stringify(calls), /private title|example\.test/);
    api.reportGameCreate("brief", { error: "rejected" }, {});
    if (protocol === "legacy") assert.equal(calls.at(-1).event, "game_create_result");
    assert.equal(calls.length, protocol === "legacy" ? 3 : 2);
    assert.equal(await tracking.flush(), "accepted");
    const count = calls.length;
    close();
    reportGamePublishClick("choose_platform", "itch");
    assert.equal(await tracking.flush(), "disabled");
    assert.equal(calls.length, count);
  }
});

test("validate the Game product and legacy allowlist without accepting arbitrary payload fields", t => {
  assert.equal(gameTrackingConfig.product, "opengame");
  const od = { ...manifest.od, tracking: gameTrackingConfig, capabilities: [...new Set([...manifest.od.capabilities, "tracking@1"])] };
  assert.deepEqual(validateManifest({ ...manifest, od }), []);
  const { calls } = mount(t, "legacy");
  const props = { page_name: "creative_studio", area: "game_market", element: "play" };
  send("ui_click", { ...props, prompt: "private" });
  send("unregistered", props);
  send("ui_click", props);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].properties.studio_id, "game");
  assert.equal(calls[0].properties.area, "game_market");
  assert.equal(v2.trackV2ElementClicked({ page: "studio", area: "game_gallery", element: "play" }), "disabled");
});

test("share attribution requires current consent and falls back from query to last and first touch", t => {
  const attribution = { enabled: true, lastTouch: { ref_share_id: "last" }, firstTouch: { ref_share_id: "first" } };
  const { route, close } = mount(t, "v2", undefined, () => attribution);
  assert.deepEqual(v2.readV2ShareReferral(), { refShareId: "link-1" });
  attribution.enabled = false;
  assert.deepEqual(v2.readV2ShareReferral(), {});
  attribution.enabled = true;
  route.current = () => new URL("https://example.test/fixture/game");
  assert.deepEqual(v2.readV2ShareReferral(), { refShareId: "last" });
  attribution.lastTouch.ref_share_id = "https://example.test";
  assert.deepEqual(v2.readV2ShareReferral(), { refShareId: "first" });
  close();
  assert.deepEqual(v2.readV2ShareReferral(), {});
  const legacy = mount(t, "legacy", undefined, () => attribution);
  assert.deepEqual(v2.readV2ShareReferral(), {});
  legacy.close();
  mount(t, "v2", undefined, () => { throw new Error("unavailable"); });
  assert.deepEqual(v2.readV2ShareReferral(), {});
});

test("a failed bridge cannot interrupt legacy reporting or leak an unhandled rejection", async t => {
  const { bridge } = mount(t, "legacy");
  for (const invoke of [
    () => { throw new Error("offline"); },
    () => Promise.reject(new Error("busy")),
    () => Promise.resolve(hostOk(null)),
  ]) {
    bridge.invoke = invoke;
    assert.doesNotThrow(() => send("ui_click", { page_name: "creative_studio", area: "game_market", element: "play" }));
    await setImmediate();
  }
});

test("settled search and load events retain the Studio event ID across mounts", t => {
  for (let i = 0; i < 2; i++) {
    const { calls, close } = mount(t, "v2");
    v2.trackV2SearchFinished({ search_id: "search1", search_scope: "template", query_text: "test", duration_ms: 1, result_count: 0 });
    v2.trackV2WorkLoadFinished({ load_id: "load1", work_id: "w1", load_scene: "gallery", outcome: "success", duration_ms: 1, is_owner_view: false });
    assert.equal(calls[0].properties.event_id, deterministicV2EventId("search_finished", "search1"));
    assert.equal(calls[1].properties.event_id, deterministicV2EventId("work_load_finished", "load1"));
    close();
  }
});

test("deduplicate by visit and account, discard unsafe fields and release impressions on opt-out", async t => {
  const { bridge, calls, tracking, account } = mount(t, "v2");
  const view = { page: "studio", area: "game_remix", element: "remix_panel", work_id: "https://example.test", title: "private" };
  assert.deepEqual(v2.readV2ShareReferral(), {});
  assert.equal(v2.getV2ActivePageContext().studio, "game");
  assert.equal(v2.trackV2ElementViewed(view), "queued");
  assert.equal(v2.trackV2ElementViewed(view), "duplicate");
  assert.ok(!("work_id" in calls[0].properties || "title" in calls[0].properties));
  account.owner = () => "another";
  bridge.accepted = false;
  assert.equal(v2.trackV2ElementViewed(view), "queued");
  assert.equal(await tracking.track("element_viewed", {}), "disabled");
  await setImmediate();
  bridge.accepted = true;
  assert.equal(v2.trackV2ElementViewed(view), "queued");
  const search = { search_id: "s1", search_scope: "template", query_text: "hello https://example.test", result_count: -1, duration_ms: 1.9 };
  assert.equal(v2.trackV2SearchFinished(search), "queued");
  assert.equal(v2.trackV2SearchFinished(search), "duplicate");
  assert.equal(calls.at(-1).properties.query_text, "hello [url]");
  assert.equal(calls.at(-1).properties.result_count, 0);
  const load = { load_id: "l1", work_id: "w1", load_scene: "gallery", outcome: "success", duration_ms: 42 };
  assert.equal(v2.trackV2WorkLoadFinished(load), "invalid");
  assert.equal(v2.trackV2WorkLoadFinished({ ...load, is_owner_view: false }), "queued");
  assert.equal(v2.trackV2WorkLoadFinished({ ...load, is_owner_view: false }), "duplicate");
});
