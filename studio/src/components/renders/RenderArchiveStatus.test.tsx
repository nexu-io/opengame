// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RenderArchiveStatus } from "./RenderArchiveStatus";
import { readRenderArchive, serverRenderJobs, type RenderArchive } from "./renderQueueState";

const mode = vi.hoisted(() => ({ cloud: true }));
vi.mock("../../i18n/I18n", () => ({ useI18n: () => ({ t: (text: string) => text }) }));
vi.mock("../../utils/cloudRuntime", async importOriginal => ({
  ...await importOriginal<typeof import("../../utils/cloudRuntime")>(),
  useCloudDisklessMode: () => mode.cloud,
}));
vi.mock("../../motion/WorkspaceChromeContext", () => ({ useOptionalWorkspaceChrome: () => null }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
const onError = vi.fn();
const button = (label: string) => [...host.querySelectorAll("button")].find(node => node.textContent === label);
const render = (archive?: RenderArchive) => act(() => root.render(
  <RenderArchiveStatus jobId="export-1" archive={archive} onError={onError} />,
));

beforeEach(() => {
  mode.cloud = true;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  onError.mockReset();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe("export library save status", () => {
  it("reads the save status from the render list and drops malformed values", () => {
    const [job] = serverRenderJobs([{ id: "export-1", filename: "a.mp4", status: "complete", archive: { state: "completed", assetId: "a1", versionId: "v1", updatedAt: 5 } }]);
    expect(job.archive).toEqual({ state: "completed", assetId: "a1", versionId: "v1", updatedAt: 5 });
    expect(readRenderArchive({ state: "unknown" })).toBeUndefined();
    expect(serverRenderJobs([{ id: "export-2", filename: "b.mp4" }])[0]).not.toHaveProperty("archive");
    expect(serverRenderJobs([{ id: "export-3", filename: "c.mp4", status: "complete", archive: null }])[0].archive).toBeNull();
  });

  it("shows a completed save without offering to save again", () => {
    render({ state: "completed", assetId: "a1", versionId: "v1", updatedAt: Date.now() });
    expect(host.textContent).toContain("Saved to Assets");
    expect(button("Try again")).toBeUndefined();
    expect(button("Save to Assets")).toBeUndefined();
  });

  it("retries a failed save through the export API and shows the queued save", async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ archive: { state: "queued", updatedAt: Date.now() } }), { status: 202 }));
    render({ state: "failed", errorCode: "STORAGE_ERROR", updatedAt: Date.now() });
    expect(host.textContent).toContain("Could not save to Assets");
    await act(async () => { button("Try again")!.click(); });
    expect(fetch).toHaveBeenCalledWith("/motion-api/exports/export-1/archive", expect.objectContaining({ method: "POST" }));
    expect(host.textContent).toContain("Saving to Assets…");
    expect(onError).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("checks the save again after a retry, even once polling for the stuck save has stopped", async () => {
    vi.useFakeTimers();
    const stuck = { state: "running", updatedAt: Date.now() - 11 * 60_000 };
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => (
      String(url).endsWith("/archive")
        ? new Response(JSON.stringify({ archive: stuck }), { status: 202 })
        : new Response(JSON.stringify({ job: { archive: stuck } }), { status: 200 })
    ));
    render(stuck as RenderArchive);
    for (let i = 0; i < 200; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    const polls = () => fetch.mock.calls.filter(([url]) => !String(url).endsWith("/archive")).length;
    const stopped = polls();
    await act(async () => { button("Try again")!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(polls()).toBe(stopped + 1);
    vi.useRealTimers();
  });

  it("explains an oversized video and offers no retry", () => {
    render({ state: "failed", errorCode: "ASSET_TOO_LARGE", updatedAt: Date.now() });
    expect(host.textContent).toContain("Too large to save to Assets");
    expect(button("Try again")).toBeUndefined();
  });

  it("offers a manual retry for a save left queued or running for more than ten minutes", () => {
    vi.useFakeTimers();
    render({ state: "queued", updatedAt: Date.now() - 11 * 60_000 });
    expect(button("Try again")).toBeDefined();
    render({ state: "running", updatedAt: Date.now() - 11 * 60_000 });
    expect(button("Try again")).toBeDefined();
    render({ state: "running", updatedAt: Date.now() });
    expect(button("Try again")).toBeUndefined();
    vi.useRealTimers();
  });

  it("offers Save to Assets for a listed export that was never saved, without asking the server again", () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, "fetch");
    render(null);
    vi.advanceTimersByTime(10_000);
    expect(button("Save to Assets")).toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("renders nothing outside the cloud", () => {
    mode.cloud = false;
    render({ state: "completed", updatedAt: Date.now() });
    expect(host.textContent).toBe("");
  });
});
