/**
 * The cloud workspace's Motion projects as conversation code sees them (OPEND-6673).
 *
 * Cloud Motion projects live in the api's database, not in the person's data directory. The cloud bridge registers
 * one lookup per workspace store directory, already bound to that store's workspace, so a cloud turn can check an
 * attached Motion project before it starts. Without a registration (the local app) nothing is looked up here.
 */

/** A Motion project of the workspace that is not in the trash, by its ID; null when there is none. */
export type MotionProjectLookup = (projectId: string) => Promise<{ title: string } | null>;

const registered = new Map<string, MotionProjectLookup>();

export function setMotionProjectLookup(directory: string, lookup: MotionProjectLookup | undefined): void {
  if (lookup) registered.set(directory, lookup);
  else registered.delete(directory);
}

export function motionProjectLookupFor(directory: string): MotionProjectLookup | undefined {
  return registered.get(directory);
}
