import assert from 'node:assert/strict';
import { runtimeEnv } from '../../shared/runtime-env.ts';
import { hash } from 'node:crypto';
import test from 'node:test';
import { evaluateKernelGates, type KernelToolDefinition } from '../../shared/opendesign-kernel-tools.ts';
import { pilotTurnTools } from '../../src/mcp/pilot-turn-tools.ts';

// Description and input schema snapshots from the pre-community tool lists.
const contracts = {
  opendesign_catalog: {
    kernel: '67715ad972ab59bb58799d9dd35203c30b0a39381a097e6ec96b11e33375091b',
    pilot: '96f7deb24bf4fba5a9d0f902e86ac43e6582f33e8bea3c1dabaac430be9f323d',
  },
  opendesign_publish: {
    kernel: 'f83f945e7bf005f43963de836236c3523ce4162ca2e25d78fcfa5956d7950f45',
    pilot: 'cae2dff30f5613df0b28f0a473814f5325a2d3631b5b2acd0ac507a60f94b135',
  },
};

function tool(list: readonly KernelToolDefinition[], name: string) {
  const result = list.find(entry => entry.name === name);
  assert.ok(result);
  return result;
}

async function load(flag?: string): Promise<readonly KernelToolDefinition[]> {
  const previous = runtimeEnv.source.HTML_COMMUNITY_ENABLED;
  try {
    if (flag === undefined) delete runtimeEnv.source.HTML_COMMUNITY_ENABLED;
    else runtimeEnv.source.HTML_COMMUNITY_ENABLED = flag;
    return (await import('../../shared/opendesign-kernel-tools.ts?variant=' + flag)).OPENDESIGN_KERNEL_TOOLS;
  } finally {
    if (previous === undefined) delete runtimeEnv.source.HTML_COMMUNITY_ENABLED;
    else runtimeEnv.source.HTML_COMMUNITY_ENABLED = previous;
  }
}

test('standard tool descriptions and schemas stay unchanged without community access', async () => {
  const standard = await load('false');
  for (const [name, expected] of Object.entries(contracts)) {
    for (const [scope, list] of [['kernel', standard], ['pilot', pilotTurnTools()]] as const) {
      const { description, inputSchema } = tool(list, name);
      assert.equal(hash('sha256', JSON.stringify({ description, inputSchema })), expected[scope], scope + ' ' + name);
    }
  }
  for (const value of ['false', '', 'invalid']) {
    assert.deepEqual(await load(value), standard);
  }
});

test('enabled community tools retain the original guidance and add HTML options', async () => {
  const standard = await load('false');
  const full = await load('true');
  assert.deepEqual(await load(), full);
  for (const [base, enabled] of [
    [standard, full],
    [pilotTurnTools(), pilotTurnTools([], true)],
    [pilotTurnTools(), pilotTurnTools([{ name: 'opendesign_publish' }], true)],
  ] as const) {
    assert.equal(evaluateKernelGates(enabled).ok, true);
    for (const original of base) {
      const current = tool(enabled, original.name);
      if (!Object.hasOwn(contracts, original.name)) {
        assert.deepEqual(current, original);
        continue;
      }
      assert.ok(current.description.startsWith(original.description), original.name);
      assert.match(JSON.stringify(current.inputSchema), /html_community/);
    }
  }
});
