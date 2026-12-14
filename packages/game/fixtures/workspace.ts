import { getGameHost } from "../src/host/binding";
import { loadGameWorkspace } from "../src/host/chrome/briefs";

// Exercise the same data-before-module ordering as the mounted workspace.
export async function loadWorkspace() {
  const { SuperAgentWorkspace } = await loadGameWorkspace(
    getGameHost(), () => import("../../../studio/src/super-agent/SuperAgentWorkspace"),
  );
  return SuperAgentWorkspace;
}
