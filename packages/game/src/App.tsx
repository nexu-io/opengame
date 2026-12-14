import { StudioPortalProvider } from "../../../studio/src/components/ui/PortalContainer";
import { isBasePath, type MountContext, type MountHandle } from "@opendesignai/contracts";
import { connectShell } from "@opendesignai/shell-sdk";
import { ShellProvider } from "@opendesignai/shell-sdk/react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, useLocation } from "react-router";
import { RouterProvider } from "react-router/dom";
import { bindGameHost } from "./host/binding";
import type { GameFeedback } from "./GameWorkspace";
import { GameHostProvider } from "./host/context";
import type { BoundGameHost } from "./host/types";
import { createGameAccount } from "./host/account/session";
import { createGameStorage } from "./host/storage";
import { createGameTracking } from "./host/tracking";
import { createGameApi } from "./host/api";
import { createGameRoute, knownPage } from "./host/router/routes";
import { loadGameWorkspace } from "./host/chrome/briefs";
import { gameI18n, isLocale, useI18n } from "./host/i18n";
import "./game.css";

function MissingPage() {
  const { t } = useI18n();
  return <main><h1>{t("Page not found")}</h1><Link to="/">{t("Game Studio")}</Link></main>;
}

let mounting = false;
export async function mount(el: HTMLElement, ctx: MountContext): Promise<MountHandle> {
  const { basePath } = ctx;
  if (typeof basePath !== "string" || !isBasePath(basePath)) throw new Error("Invalid Game base path");
  if (mounting) throw new Error("Game host is already mounted");
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const doc = el.ownerDocument;
  const root = doc.createElement("section");
  const viewport = doc.createElement("div");
  const portalRoot = doc.createElement("div");
  let renderer: ReturnType<typeof createRoot> | undefined;
  let router: ReturnType<typeof createBrowserRouter> | undefined;
  let disposing: Promise<void> | undefined;
  let host: BoundGameHost | undefined;
  let workspace: typeof import("./GameWorkspace") | undefined;
  const cleanups: Array<() => void> = [];

  async function dispose() {
    const failures: unknown[] = [];
    const attempt = (run: () => void) => {
      try { run(); } catch (error) { failures.push(error); }
    };
    if (host) {
      try { await workspace?.flushWorkspace(host); } catch (error) { failures.push(error); }
    }
    attempt(() => renderer?.unmount());
    attempt(() => router?.dispose());
    attempt(() => workspace?.clearWorkspace());
    if (host) {
      const { storage, tracking } = host;
      const results = await Promise.allSettled([
        Promise.resolve().then(() => storage.flush()), Promise.resolve().then(() => tracking.flush()),
      ]);
      for (const result of results) if (result.status === "rejected") failures.push(result.reason);
    }
    attempt(() => lifetime.abort());
    for (const cleanup of cleanups.reverse()) attempt(cleanup);
    attempt(() => root.remove());
    mounting = false;
    if (failures.length) throw new AggregateError(failures, "Game cleanup failed");
  }
  const unmount = () => disposing ??= dispose();
  mounting = true;
  try {
    root.dataset.motionUi = "";
    root.dataset.motionStudio = "";
    root.dataset.gameRoot = "";
    viewport.dataset.gameViewport = "";
    root.append(viewport, portalRoot);
    el.append(root);
    const reflectTheme = () => {
      const theme = el.closest("[data-theme]")?.getAttribute("data-theme");
      root.dataset.theme = theme === "light" || theme === "paper" ? "paper" : "dark";
    };
    reflectTheme();
    const observer = new MutationObserver(reflectTheme);
    for (let target: Element | null = el; target; target = target.parentElement) {
      observer.observe(target, { attributes: true, attributeFilter: ["data-theme"] });
    }
    cleanups.push(() => observer.disconnect());
    const sdk = await connectShell(ctx.bridge);
    const { session, billing, chrome, projects, models } = sdk;
    const feedback: GameFeedback = {};
    const account = await createGameAccount({
      session, billing, chrome, basePath, signal,
      onUnavailable(kind) {
        if (feedback.unavailable) feedback.unavailable(kind);
        else feedback.pending = kind;
      },
    });
    const storage = await createGameStorage(sdk, account, signal, doc.defaultView ?? undefined);
    const tracking = createGameTracking(ctx, signal);
    const api = createGameApi({ sdk, signal, account, origin: doc.location.origin });
    const route = createGameRoute({
      root, basePath, chrome, signal,
      async navigate(relative, config) {
        if (!router) throw new Error("Game route unavailable");
        await router.navigate(relative, config);
      },
    });
    host = {
      session, billing, chrome, projects, models, root, portalRoot, basePath,
      signal, account, storage, tracking, route, api, i18n: gameI18n, dispose: unmount,
      async notifyBuild(chatId, title) {
        if (signal.aborted || !feedback.ready) return false;
        feedback.ready(chatId, title);
        return true;
      },
    };
    cleanups.push(bindGameHost(host));
    workspace = await loadGameWorkspace(host, () => import("./GameWorkspace"));
    const { GameWorkspace } = workspace;
    const missing = <MissingPage />;
    function WorkspaceRoute() {
      const { pathname } = useLocation();
      return knownPage(pathname) ? <GameWorkspace feedback={feedback} /> : missing;
    }
    const element = <WorkspaceRoute />;
    router = createBrowserRouter([
      { index: true, element },
      { path: "explore", caseSensitive: true, element },
      { path: "editor/:id", caseSensitive: true, element },
      { path: "play/:slug", caseSensitive: true, element },
      { path: "*", element: missing },
    ], { basename: basePath, window: doc.defaultView ?? undefined });
    renderer = createRoot(viewport);
    renderer.render(
      <ShellProvider context={ctx} sdk={sdk}>
        <GameHostProvider value={host}>
          <gameI18n.I18nProvider initialLocale={isLocale(ctx.locale) ? ctx.locale : undefined}>
            <StudioPortalProvider value={portalRoot}>
              <RouterProvider router={router} />
            </StudioPortalProvider>
          </gameI18n.I18nProvider>
        </GameHostProvider>
      </ShellProvider>,
    );
  } catch (error) {
    try { await unmount(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Game mount and cleanup failed");
    }
    throw error;
  }
  return { unmount };
}
