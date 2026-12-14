// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EDITOR_ASSET_AUTO_RELEASE_MS,
  EDITOR_ASSET_ESCAPE_HATCH_MS,
  EditorAssetLoadingOverlay,
  triggerEditorAssetRetry,
  useEditorAssetReadiness,
} from "./EditorAssetLoadingOverlay";
import { usePlayerStore } from "../player/store/playerStore";
import { registerRetryFailedAssetsHandler } from "../player/store/readinessSlice";
import { thumbnailScheduler } from "../player/lib/thumbnailScheduler";
import { ArtifactViewActive } from "../motion/ArtifactViewState";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  usePlayerStore.getState().reset();
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("EditorAssetLoadingOverlay", () => {
  it("renders a seamless solid cover with breathing mark, 4s escape hatch, and 12s auto-release", () => {
    const onSkip = vi.fn();
    act(() => {
      root!.render(<EditorAssetLoadingOverlay visible={true} onSkip={onSkip} />);
    });

    const overlay = host!.querySelector('[data-testid="editor-asset-loading-overlay"]');
    expect(overlay).not.toBeNull();
    expect(overlay?.getAttribute("data-visible")).toBe("true");
    expect(overlay?.textContent).toContain("Opening project…");
    expect(host!.querySelector('[data-testid="editor-asset-loading-skip"]')).toBeNull();

    // After 4s, the escape button appears cleanly and invokes onSkip when clicked.
    act(() => {
      vi.advanceTimersByTime(EDITOR_ASSET_ESCAPE_HATCH_MS + 20);
    });
    expect(overlay?.textContent).toContain("Opening project…");
    const skipBtn = host!.querySelector<HTMLButtonElement>('[data-testid="editor-asset-loading-skip"]');
    expect(skipBtn).not.toBeNull();
    expect(skipBtn?.textContent).toContain("Enter editor now");
    act(() => skipBtn!.click());
    expect(onSkip).toHaveBeenCalledTimes(1);

    // Auto-releases at 12s if the user never clicked Skip.
    act(() => {
      vi.advanceTimersByTime(EDITOR_ASSET_AUTO_RELEASE_MS);
    });
    expect(onSkip).toHaveBeenCalledTimes(2);
  });

  it("fades out cleanly and unmounts once visible becomes false", () => {
    const onSkip = vi.fn();
    act(() => {
      root!.render(<EditorAssetLoadingOverlay visible={true} onSkip={onSkip} />);
    });
    act(() => {
      root!.render(<EditorAssetLoadingOverlay visible={false} onSkip={onSkip} />);
    });
    const overlay = host!.querySelector('[data-testid="editor-asset-loading-overlay"]');
    expect(overlay?.getAttribute("data-visible")).toBe("false");

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(host!.querySelector('[data-testid="editor-asset-loading-overlay"]')).toBeNull();
  });
});

describe("useEditorAssetReadiness", () => {
  it("unlocks when the file tree arrives with the preview and media pending, and retries failures in the background", async () => {
    const showToast = vi.fn(() => 1);
    const onReloadPreview = vi.fn();
    const retryThumbSpy = vi.spyOn(thumbnailScheduler, "retryFailed");
    let latest!: ReturnType<typeof useEditorAssetReadiness>;

    function Harness({ fileTreeLoaded = false }: { fileTreeLoaded?: boolean }) {
      latest = useEditorAssetReadiness({
        projectId: "proj-1",
        fileTreeLoaded,
        unreachableProject: false,
        compositionMissing: false,
        showToast,
        onReloadPreview,
      });
      return null;
    }

    usePlayerStore.getState().beginTimelineSession("proj-1");
    const gen = usePlayerStore.getState().beginAssetReadinessLoad();

    act(() => root!.render(<Harness fileTreeLoaded={false} />));
    expect(latest.blocking).toBe(true);
    expect(usePlayerStore.getState().editorInputLocked).toBe(true);

    act(() => root!.render(<Harness fileTreeLoaded />));
    expect(latest.blocking).toBe(false);
    expect(usePlayerStore.getState().assetReadinessPhase).toBe("loading");
    expect(usePlayerStore.getState().editorInputLocked).toBe(false);

    const retrySpy = vi.fn(async () => {
      usePlayerStore.getState().updateAssetReadiness(
        { status: "ready", completed: 5, total: 5, failed: [] },
        gen,
      );
      return [];
    });
    registerRetryFailedAssetsHandler(gen, retrySpy);

    // Media finishes independently, reporting its failure in the open editor.
    act(() => {
      usePlayerStore.getState().updateAssetReadiness(
        {
          status: "ready",
          completed: 5,
          total: 5,
          failed: [{ id: "img-2", label: "sarah.jpg", kind: "image", reason: "error" }],
        },
        gen,
      );
    });

    expect(latest.blocking).toBe(false);
    expect(usePlayerStore.getState().editorInputLocked).toBe(false);
    expect(showToast).toHaveBeenCalledTimes(1);
    const [message, tone, presentation, action] = showToast.mock.calls[0] as unknown as [
      string,
      string,
      string,
      { label: string; onClick: () => Promise<void> },
    ];
    expect(message).toContain("sarah.jpg");
    expect(tone).toBe("error");
    expect(presentation).toBe("feedback");
    expect(action.label).toBe("Retry");

    await act(async () => {
      await action.onClick();
    });
    expect(latest.blocking).toBe(false);
    expect(retrySpy).toHaveBeenCalledTimes(1);
    expect(retryThumbSpy).toHaveBeenCalledWith("proj-1");
    expect(onReloadPreview).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenLastCalledWith("Assets reloaded", "info", "feedback");
  });

  it("unlocks input while media continues loading when the user skips the initial cover", () => {
    const showToast = vi.fn(() => 1);
    let latest!: ReturnType<typeof useEditorAssetReadiness>;

    function Harness() {
      latest = useEditorAssetReadiness({
        projectId: "proj-skip",
        fileTreeLoaded: false,
        unreachableProject: false,
        compositionMissing: false,
        showToast,
      });
      return null;
    }

    usePlayerStore.getState().beginTimelineSession("proj-skip");
    usePlayerStore.getState().beginAssetReadinessLoad();

    act(() => root!.render(<Harness />));
    expect(latest.blocking).toBe(true);
    expect(usePlayerStore.getState().editorInputLocked).toBe(true);

    act(() => latest.skip());
    expect(latest.blocking).toBe(false);
    expect(usePlayerStore.getState().assetReadinessPhase).toBe("loading");
    expect(usePlayerStore.getState().editorInputLocked).toBe(false);
  });

  it("falls back to reloading preview when retrying non-DOM-retryable failures such as fonts", async () => {
    const showToast = vi.fn(() => 1);
    const onReloadPreview = vi.fn();

    function Harness() {
      useEditorAssetReadiness({
        projectId: "proj-font",
        fileTreeLoaded: true,
        unreachableProject: false,
        compositionMissing: false,
        showToast,
        onReloadPreview,
      });
      return null;
    }

    usePlayerStore.getState().beginTimelineSession("proj-font");
    usePlayerStore.getState().markPreviewBooted();
    const gen = usePlayerStore.getState().beginAssetReadinessLoad();
    registerRetryFailedAssetsHandler(gen, async () => usePlayerStore.getState().assetReadinessFailed);

    act(() => root!.render(<Harness />));
    act(() => {
      usePlayerStore.getState().updateAssetReadiness(
        {
          status: "ready",
          completed: 1,
          total: 1,
          failed: [{ id: "fonts", label: "Fonts", kind: "font", reason: "timeout" }],
        },
        gen,
      );
    });

    await act(async () => {
      await triggerEditorAssetRetry();
    });
    expect(onReloadPreview).toHaveBeenCalledTimes(1);
  });

  it("releases the cover and unlocks input after a preview load error", () => {
    const showToast = vi.fn(() => 1);
    let latest!: ReturnType<typeof useEditorAssetReadiness>;

    function Harness() {
      latest = useEditorAssetReadiness({
        projectId: "proj-err",
        fileTreeLoaded: false,
        unreachableProject: false,
        compositionMissing: false,
        showToast,
      });
      return null;
    }

    usePlayerStore.getState().beginTimelineSession("proj-err");
    act(() => root!.render(<Harness />));
    expect(latest.blocking).toBe(true);

    act(() => {
      usePlayerStore.getState().setPreviewLoadError(true);
    });
    expect(latest.blocking).toBe(false);
    expect(usePlayerStore.getState().editorInputLocked).toBe(false);
  });

  it("dismisses the asset-failure toast when leaving the Motion view and suppresses background failure toasts while inactive", () => {
    let nextToastId = 10;
    const showToast = vi.fn(() => ++nextToastId);
    const dismissToast = vi.fn();

    function Harness({ active }: { active: boolean }) {
      return (
        <ArtifactViewActive.Provider value={active}>
          <Inner />
        </ArtifactViewActive.Provider>
      );
    }

    function Inner() {
      useEditorAssetReadiness({
        projectId: "proj-leave",
        fileTreeLoaded: true,
        unreachableProject: false,
        compositionMissing: false,
        showToast,
        dismissToast,
      });
      return null;
    }

    usePlayerStore.getState().beginTimelineSession("proj-leave");
    const gen = usePlayerStore.getState().assetReadinessGeneration;
    act(() => root!.render(<Harness active={true} />));

    act(() => {
      usePlayerStore.getState().updateAssetReadiness(
        {
          status: "ready",
          completed: 2,
          total: 2,
          failed: [
            { id: "a1", label: "a1.png", kind: "img", reason: "error" },
            { id: "a2", label: "a2.png", kind: "img", reason: "error" },
          ],
        },
        gen,
      );
    });

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(
      "2 assets failed to load",
      "error",
      "feedback",
      expect.objectContaining({ label: "Retry" }),
    );
    expect(dismissToast).not.toHaveBeenCalled();

    // Navigating away from Motion deactivates ArtifactViewActive and clears the active failure toast.
    act(() => root!.render(<Harness active={false} />));
    expect(dismissToast).toHaveBeenCalledWith(11);

    // New failures arriving while hidden must not emit a cross-route toast.
    showToast.mockClear();
    act(() => {
      usePlayerStore.getState().beginTimelineSession("proj-leave");
      const nextGen = usePlayerStore.getState().assetReadinessGeneration;
      usePlayerStore.getState().updateAssetReadiness(
        {
          status: "ready",
          completed: 1,
          total: 1,
          failed: [{ id: "a3", label: "a3.png", kind: "img", reason: "error" }],
        },
        nextGen,
      );
    });
    expect(showToast).not.toHaveBeenCalled();
  });

});
