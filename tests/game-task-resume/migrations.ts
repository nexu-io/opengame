import assert from 'node:assert/strict';
import { copyFile, cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Exercise the draft only in a test-owned copy. Production migration discovery stays unchanged.
export async function stageGameMigrations(directory: string) {
  const source = fileURLToPath(new URL('../../src/db/migrations', import.meta.url));
  const folder = join(directory, 'with-game-tasks');
  await cp(source, folder, { recursive: true });
  const journal = join(folder, 'meta/_journal.json');
  const plan = JSON.parse(await readFile(journal, 'utf8'));
  assert.equal(plan.entries.length, 34);
  assert.equal(plan.entries.at(-1).tag, '0033_library_quota_ledger');
  const tag = '0034_game_task_resume';
  await copyFile(join(source, '../pending', tag + '.sql'), join(folder, tag + '.sql'));
  plan.entries.push({ idx: 34, version: '7', when: 1798531200000, tag, breakpoints: true });
  await writeFile(journal, JSON.stringify(plan));
  return folder;
}
