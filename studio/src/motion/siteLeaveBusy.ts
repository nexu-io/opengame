type BusyProbe = () => boolean;
const probes = new Set<BusyProbe>();

/** Products report work that leaving the document would interrupt, such as a running Agent task. */
export function registerSiteLeaveBusy(probe: BusyProbe): () => void {
  probes.add(probe);
  return () => { probes.delete(probe); };
}

export function siteLeaveBusy(): boolean {
  for (const probe of probes) if (probe()) return true;
  return false;
}
