import test from 'node:test';
import assert from 'node:assert/strict';
import { access, stat } from 'node:fs/promises';
import { BUNDLED_GAME_TOOLBOX_SECTIONS, bundledGameToolbox, gameToolboxServiceIds, gameToolboxServices, resolveGameToolbox } from '../shared/game-toolbox.ts';
import { gameTools } from '../shared/game-tools.ts';
import { workflowRegistry } from '../shared/workflow.ts';

const live = () => resolveGameToolbox({ tools: gameTools.map(tool => tool.name), gameSections: workflowRegistry.game.sections });

test('every toolbox service has a unique registered id and a usable prompt', () => {
  assert.deepEqual(gameToolboxServices.map(service => service.id), [...gameToolboxServiceIds]);
  for (const service of gameToolboxServices) {
    assert.ok(service.title && service.summary && service.scenario && service.invoke && service.prompt, service.id);
    assert.ok(service.tools.length > 0, `${service.id} names the tools the Agent calls`);
  }
});

test('availability follows the live tool and workflow registries', () => {
  const byId = Object.fromEntries(live().services.map(entry => [entry.id, entry]));
  for (const id of ['publish', 'ip-review', 'playtest', 'trailer'] as const) assert.equal(byId[id].availability, 'available', id);
  assert.equal(byId.publish.workflowUri, 'openmotion://workflow/game/wechat');
  const helper = gameToolboxServices.find(service => service.id === 'wechat-helper')!;
  const registered = Object.values(workflowRegistry.game.sections).includes(helper.reference!);
  assert.equal(byId['wechat-helper'].availability, registered ? 'available' : 'coming-soon');
});

test('a missing tool or unregistered document keeps a service coming soon, and registering it makes it available', () => {
  const sections = { ...workflowRegistry.game.sections } as Record<string, string>;
  const helper = 'skills/openmotion-game/references/wechat-official-helper.md';
  for (const [key, value] of Object.entries(sections)) if (value === helper) delete sections[key];
  const before = resolveGameToolbox({ tools: gameTools.map(tool => tool.name), gameSections: sections });
  assert.equal(before.services.find(entry => entry.id === 'wechat-helper')!.availability, 'coming-soon');
  const after = resolveGameToolbox({ tools: gameTools.map(tool => tool.name), gameSections: { ...sections, wechatHelper: helper } });
  const entry = after.services.find(item => item.id === 'wechat-helper')!;
  assert.equal(entry.availability, 'available');
  assert.equal(entry.workflowUri, 'openmotion://workflow/game/wechatHelper');
  const noTrailer = resolveGameToolbox({ tools: gameTools.map(tool => tool.name).filter(name => name !== 'openmotion_game_trailer'), gameSections: sections });
  assert.equal(noTrailer.services.find(item => item.id === 'trailer')!.availability, 'coming-soon');
});

test('referenced documents exist and Studio’s offline snapshot never claims an unregistered document', async () => {
  for (const service of gameToolboxServices) {
    for (const tool of service.tools) assert.ok(gameTools.some(entry => entry.name === tool), `${service.id}: ${tool} is not a registered game tool`);
  }
  for (const [section, document] of Object.entries(BUNDLED_GAME_TOOLBOX_SECTIONS)) {
    assert.equal((workflowRegistry.game.sections as Record<string, string>)[section], document, `${section} must match shared/workflow.ts`);
    await access(new URL(`../${document}`, import.meta.url));
  }
});

test('the offline snapshot lists every service and keeps the unshipped helper coming soon', () => {
  const offline = bundledGameToolbox().services;
  assert.equal(offline.length, gameToolboxServices.length);
  assert.equal(offline.find(entry => entry.id === 'wechat-helper')!.availability, 'coming-soon');
  assert.equal(offline.find(entry => entry.id === 'publish')!.availability, 'available');
});

test('every thumbnail named by the registry ships in Studio’s art folder and stays small', async () => {
  for (const service of gameToolboxServices) {
    if (!service.thumbnail) continue;
    assert.match(service.thumbnail, /^[a-z0-9-]+\.(svg|webp)$/, `${service.id}: thumbnail must be a plain svg/webp file name`);
    const info = await stat(new URL(`../studio/src/super-agent/art/game-toolbox/${service.thumbnail}`, import.meta.url));
    assert.ok(info.size <= 60 * 1024, `${service.id}: ${service.thumbnail} is ${info.size} bytes, over 60 KB`);
  }
});
