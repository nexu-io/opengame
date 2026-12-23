import { installWorkspaceWriteGuard } from './motion/workspaceTransition';
import { installPublicBaseRouting } from './utils/publicBase';

// Imported first by the entry modules so the merged-site URL translation is in place before any other module
// evaluates, fetches or resolves a built file. Nothing is installed without the public base element.
const uninstallPublicBaseRouting = installPublicBaseRouting();
const uninstallWorkspaceWriteGuard = installWorkspaceWriteGuard();
import.meta.hot?.dispose(() => {
  uninstallWorkspaceWriteGuard();
  uninstallPublicBaseRouting();
});
