import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  designProjectsFor,
  hasPersistedDesignEntry,
} from '../design-projects.ts';
import { setChatProjectStore } from '../gateway/chat-project-bindings.ts';
import {
  clearCloudTrackingActorCacheForTests,
  installCloudTrackingBridgeHooks,
  runWithCloudTrackingActor,
} from '../gateway/cloud-tracking-context.ts';
import { superAgentConversations } from '../gateway/super-agent.ts';
import { WorkspaceStore } from '../workspace.ts';
import type {
  CloudBridgeGenerationFinishedEvent,
  CloudBridgeWorkCreatedEvent,
  CloudBridgeWorkUsableEvent,
  CloudTrackingBridgeActor,
} from '../shared/cloud-tracking-bridge.ts';
import { PILOT_RUNTIME_ID } from '../shared/agent-runtimes.ts';

describe('OpenDesign Tracking v2 — DesignProjects & 3-gate Pilot delivery', () => {
  it('enforces Gate 1 (hasPersistedDesignEntry) for persisted non-empty entry files', () => {
    assert.equal(hasPersistedDesignEntry({ entry: 'index.html', files: [] }), false);
    assert.equal(hasPersistedDesignEntry({ entry: 'index.html', files: [{ path: 'style.css', size: 120 }] }), false);
    assert.equal(hasPersistedDesignEntry({ entry: 'index.html', files: [{ path: 'index.html', size: 0 }] }), false);
    assert.equal(hasPersistedDesignEntry({ entry: '', files: [{ path: 'index.html', size: 120 }] }), false);
    assert.equal(hasPersistedDesignEntry({ entry: 'index.html', files: [{ path: 'index.html', size: 256 }] }), true);
  });

  it('emits work_created for Design create/duplicate without premature work_usable_reached, and enforces all 3 delivery gates', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'od-tracking-design-int-'));
    const createdEvents: Array<{ actor: CloudTrackingBridgeActor; event: CloudBridgeWorkCreatedEvent }> = [];
    const usableEvents: Array<{ actor: CloudTrackingBridgeActor; event: CloudBridgeWorkUsableEvent }> = [];
    clearCloudTrackingActorCacheForTests();
    installCloudTrackingBridgeHooks({
      onWorkCreated(actor, event) {
        createdEvents.push({ actor, event });
      },
      onWorkUsableReached(actor, event) {
        usableEvents.push({ actor, event });
      },
      async onTurnStarted() {
        return { isWorkUsableBeforeTurn: false };
      },
      onTurnFinished() {},
      onFeedbackSubmitted() {},
    });

    try {
      const store = new WorkspaceStore(dir);
      const designs = designProjectsFor(dir);
      const agentActor: CloudTrackingBridgeActor = {
        accountId: 'acc-design-1',
        externalWorkspaceId: 'ws-design-1',
        workspaceType: 'personal',
        caller: 'own_agent',
        chatId: 'chat-design-1',
        turnId: 'og-turn:chat-design-1:req-1',
        traceId: 'trace-design-1',
      };
      const userActor: CloudTrackingBridgeActor = {
        accountId: 'acc-design-1',
        externalWorkspaceId: 'ws-design-1',
        workspaceType: 'personal',
        caller: 'user',
        traceId: 'trace-design-2',
      };

      const ppt = await runWithCloudTrackingActor(agentActor, dir, () =>
        designs.create({ requestId: 'req-ppt-1', scenario: 'deck', title: 'Pitch Deck' }),
      );
      const proto = await runWithCloudTrackingActor(userActor, dir, () =>
        designs.create({ requestId: 'req-proto-1', scenario: 'prototype', title: 'CRM Mockup' }),
      );
      const copy = await runWithCloudTrackingActor(userActor, dir, () =>
        designs.duplicate(ppt.id, { requestId: 'req-ppt-dup-1' }),
      );

      assert.equal(createdEvents.length, 3);
      assert.equal(createdEvents[0]!.event.workId, ppt.id);
      assert.equal(createdEvents[0]!.event.workType, 'ppt');
      assert.equal(createdEvents[0]!.event.studio, 'design');
      assert.equal(createdEvents[0]!.event.createMode, 'brief');
      assert.equal(createdEvents[0]!.event.caller, 'own_agent');
      assert.equal(createdEvents[0]!.event.chatId, 'chat-design-1');

      assert.equal(createdEvents[1]!.event.workId, proto.id);
      assert.equal(createdEvents[1]!.event.workType, 'prototype');
      assert.equal(createdEvents[1]!.event.createMode, 'blank');
      assert.equal(createdEvents[1]!.event.caller, 'user');

      assert.equal(createdEvents[2]!.event.workId, copy.id);
      assert.equal(createdEvents[2]!.event.workType, 'ppt');
      assert.equal(createdEvents[2]!.event.createMode, 'remix');
      assert.equal(createdEvents[2]!.event.sourceWorkId, ppt.id);

      // Register in-memory bound projects for the conversation to exercise deliverPilotDesigns directly.
      const boundProjects = [
        {
          studio: 'design' as const,
          projectId: ppt.id,
          shelfProjectId: 'shelf-ppt-1',
          access: 'rw' as const,
          addedAt: Date.now(),
        },
        {
          studio: 'design' as const,
          projectId: proto.id,
          shelfProjectId: 'shelf-proto-1',
          access: 'rw' as const,
          addedAt: Date.now(),
        },
      ];
      setChatProjectStore(dir, {
        list: async () => boundProjects,
        add: async () => {},
        remove: async () => {},
      });

      const conversations = superAgentConversations(store) as unknown as {
        deliverPilotDesigns: (active: Record<string, unknown>, outcome: Record<string, unknown>) => Promise<void>;
      };

      // Case 1: Unedited blank starter stub (no revisions edited) -> must NOT emit work_usable_reached.
      const activeUnedited = {
        chat: {
          id: 'chat-design-1',
          artifacts: [] as Array<Record<string, unknown>>,
          messages: [] as Array<Record<string, unknown>>,
        },
        v2Actor: agentActor,
        v2TurnId: 'og-turn:chat-design-1:req-1',
        v2TraceId: 'trace-design-1',
      };
      await runWithCloudTrackingActor(agentActor, dir, () =>
        conversations.deliverPilotDesigns(activeUnedited, { state: 'idle', revisions: {} }),
      );
      assert.equal(usableEvents.length, 0, 'unedited blank starter stubs must not emit work_usable_reached');

      // Case 2: Edited PPT whose latest revision explicitly failed visual verification -> Gate 2 blocks work_usable_reached.
      await writeFile(path.join(ppt.path, 'index.html'), '<!doctype html><html><body><section>Slide 1 broken</section></body></html>');
      const brokenDetail = await designs.get(ppt.id);
      const verifyDir = path.join(dir, 'design', 'diagnostics', ppt.id);
      await mkdir(verifyDir, { recursive: true });
      await writeFile(
        path.join(verifyDir, 'last-verify.json'),
        JSON.stringify({
          revision: brokenDetail.revision,
          verifiedAt: Date.now(),
          status: 'verified',
          ok: false,
        }),
      );
      const activeFailedVerify = {
        chat: {
          id: 'chat-design-1',
          artifacts: [] as Array<Record<string, unknown>>,
          messages: [] as Array<Record<string, unknown>>,
        },
        v2Actor: agentActor,
        v2TurnId: 'og-turn:chat-design-1:req-2',
        v2TraceId: 'trace-design-2',
      };
      await runWithCloudTrackingActor(agentActor, dir, () =>
        conversations.deliverPilotDesigns(activeFailedVerify, {
          state: 'idle',
          revisions: { 'shelf-ppt-1': 'rev-broken' },
        }),
      );
      assert.equal(usableEvents.length, 0, 'revision with failed visual verification must not emit work_usable_reached');

      // Case 3: Agent fixes PPT so entry is persisted, verification is passing, and card is delivered -> all 3 gates pass!
      await writeFile(path.join(ppt.path, 'index.html'), '<!doctype html><html><body><section>Slide 1 clean</section></body></html>');
      const fixedDetail = await designs.get(ppt.id);
      await writeFile(
        path.join(verifyDir, 'last-verify.json'),
        JSON.stringify({
          revision: fixedDetail.revision,
          verifiedAt: Date.now(),
          status: 'verified',
          ok: true,
        }),
      );
      const activePassed = {
        chat: {
          id: 'chat-design-1',
          artifacts: [] as Array<Record<string, unknown>>,
          messages: [] as Array<Record<string, unknown>>,
        },
        v2Actor: agentActor,
        v2TurnId: 'og-turn:chat-design-1:req-3',
        v2TraceId: 'trace-design-3',
      };
      await runWithCloudTrackingActor(agentActor, dir, () =>
        conversations.deliverPilotDesigns(activePassed, {
          state: 'idle',
          revisions: { 'shelf-ppt-1': 'rev-clean' },
        }),
      );
      assert.equal(usableEvents.length, 1);
      assert.equal(usableEvents[0]!.event.workId, ppt.id);
      assert.equal(usableEvents[0]!.event.workType, 'ppt');
      assert.equal(usableEvents[0]!.event.studio, 'design');
      assert.equal(usableEvents[0]!.event.verification, 'preview_verified');
      assert.equal(usableEvents[0]!.event.dedupKey, `design:${fixedDetail.revision}`);
      assert.equal(usableEvents[0]!.event.chatId, 'chat-design-1');
      assert.equal(usableEvents[0]!.event.turnId, 'og-turn:chat-design-1:req-3');
      assert.ok(activePassed.chat.artifacts.some(a => a.kind === 'design-project' && a.projectId === ppt.id));
    } finally {
      setChatProjectStore(dir, null);
      installCloudTrackingBridgeHooks(null);
      clearCloudTrackingActorCacheForTests();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('emits onGenerationFinished once per Pilot generate_media callId and distinguishes standalone vs in-project media', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'od-tracking-pilot-media-'));
    const genEvents: Array<{ actor: CloudTrackingBridgeActor; event: CloudBridgeGenerationFinishedEvent }> = [];
    clearCloudTrackingActorCacheForTests();
    installCloudTrackingBridgeHooks({
      onWorkCreated() {},
      onWorkUsableReached() {},
      async onTurnStarted() {
        return { isWorkUsableBeforeTurn: false };
      },
      onTurnFinished() {},
      onFeedbackSubmitted() {},
      onGenerationFinished(actor, event) {
        genEvents.push({ actor, event });
      },
    });

    try {
      const store = new WorkspaceStore(dir);
      const designs = designProjectsFor(dir);
      const actor: CloudTrackingBridgeActor = {
        accountId: 'acc-pilot-media-1',
        externalWorkspaceId: 'ws-pilot-media-1',
        workspaceType: 'personal',
        caller: 'own_agent',
        traceId: 'trace-pilot-media-1',
      };
      const ppt = await runWithCloudTrackingActor(actor, dir, () =>
        designs.create({ requestId: 'req-pilot-ppt-1', scenario: 'deck', title: 'Media Deck' }),
      );

      let currentBoundProjects: Array<{
        studio: 'game' | 'motion' | 'design';
        projectId: string;
        shelfProjectId?: string;
        access: 'rw' | 'ro';
        addedAt: number;
      }> = [];
      setChatProjectStore(dir, {
        list: async () => currentBoundProjects,
        add: async () => {},
        remove: async () => {},
      });

      const conversations = superAgentConversations(store) as unknown as {
        create: (input?: Record<string, unknown>) => Promise<{ id: string; messages: Array<Record<string, unknown>>; artifacts: Array<Record<string, unknown>>; updatedAt: number; runtimeId?: string }>;
        runEventHandler: (
          active: Record<string, unknown>,
          runtime: Record<string, unknown>,
        ) => { handle: (ev: Record<string, unknown>) => Promise<void> };
      };
      const chat = await conversations.create({});
      chat.runtimeId = PILOT_RUNTIME_ID;

      const active = {
        stage: 'turn',
        runtimeId: PILOT_RUNTIME_ID,
        writes: Promise.resolve(),
        chat,
        v2Actor: actor,
        v2TurnId: `og-turn:${chat.id}:req-1`,
        v2TraceId: 'trace-pilot-media-1',
        v2EmittedGenerationCallIds: new Set<string>(),
      };

      const handler = conversations.runEventHandler(active, { origin: 'https://apps.open-design.ai' });

      // 1. Standalone SuperAgent image chat (no bound projects) -> workType='none', studio='super_agent'
      await runWithCloudTrackingActor(actor, dir, async () => {
        await handler.handle({
          type: 'tool.finished',
          callId: 'pilot-call-standalone-1',
          tool: 'generate_media',
          args: { kind: 'image', model: 'google/imagen-4', prompt: 'snowy mountain' },
          output: { path: 'exports/mountain.png', bytes: 15000, mimeType: 'image/png', format: 'png', kind: 'image', model: 'google/imagen-4' },
          ok: true,
          durationMs: 2400,
        });
        // Replaying the same callId must not double-emit.
        await handler.handle({
          type: 'tool.finished',
          callId: 'pilot-call-standalone-1',
          tool: 'generate_media',
          args: { kind: 'image', model: 'google/imagen-4', prompt: 'snowy mountain' },
          output: { path: 'exports/mountain.png', bytes: 15000, mimeType: 'image/png', format: 'png', kind: 'image', model: 'google/imagen-4' },
          ok: true,
          durationMs: 2400,
        });
      });

      // 2. Bind PPT design project and generate an asset inside it -> workType='ppt', studio='design', workId=ppt.id
      currentBoundProjects = [
        { studio: 'design', projectId: ppt.id, shelfProjectId: 'shelf-ppt', access: 'rw', addedAt: Date.now() },
      ];
      await runWithCloudTrackingActor(actor, dir, async () => {
        await handler.handle({
          type: 'tool.finished',
          callId: 'pilot-call-ppt-asset-1',
          tool: 'generate_media',
          args: { kind: 'image', model: 'google/imagen-4', path: `/workspace/projects/${ppt.id}/assets/hero.png` },
          output: { path: `/workspace/projects/${ppt.id}/assets/hero.png`, bytes: 20000, mimeType: 'image/png', format: 'png', kind: 'image', model: 'google/imagen-4' },
          ok: true,
          durationMs: 3100,
        });
      });

      assert.equal(genEvents.length, 2);
      assert.equal(genEvents[0]!.event.generationId, 'pilot:pilot-call-standalone-1');
      assert.equal(genEvents[0]!.event.caller, 'own_agent');
      assert.equal(genEvents[0]!.event.workId, undefined);
      assert.equal(genEvents[0]!.event.workType, 'none');
      assert.equal(genEvents[0]!.event.studio, 'super_agent');

      assert.equal(genEvents[1]!.event.generationId, 'pilot:pilot-call-ppt-asset-1');
      assert.equal(genEvents[1]!.event.caller, 'own_agent');
      assert.equal(genEvents[1]!.event.workId, ppt.id);
      assert.equal(genEvents[1]!.event.workType, 'ppt');
      assert.equal(genEvents[1]!.event.studio, 'design');
      await active.writes;
    } finally {
      setChatProjectStore(dir, null);
      installCloudTrackingBridgeHooks(null);
      clearCloudTrackingActorCacheForTests();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
