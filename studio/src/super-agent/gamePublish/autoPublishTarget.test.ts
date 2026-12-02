// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import { AUTO_PUBLISH_PENDING_MS, clearAutoPublishTarget, pendingAutoPublishTarget, rememberAutoPublishTarget, resetAutoPublishMemoryForTests } from './autoPublishTarget';

beforeEach(() => { window.localStorage.clear(); resetAutoPublishMemoryForTests(); });

it('remembers a third-party pick per game until it is cleared or stale', () => {
  rememberAutoPublishTarget('g1', 'wechat', 1000);
  rememberAutoPublishTarget('g2', 'opendesign', 1000);
  expect(pendingAutoPublishTarget('g1', 2000)).toBe('wechat');
  // OpenDesign is published by the Agent, so it never waits for the panel.
  expect(pendingAutoPublishTarget('g2', 2000)).toBeNull();
  expect(pendingAutoPublishTarget('g1', 1000 + AUTO_PUBLISH_PENDING_MS)).toBeNull();
  clearAutoPublishTarget('g1');
  expect(pendingAutoPublishTarget('g1', 2000)).toBeNull();
});

it('ignores corrupt storage', () => {
  window.localStorage.setItem('opengame.auto-publish.pending.v1', '{"g1":{"target":"nowhere","at":1}}');
  expect(pendingAutoPublishTarget('g1', 2)).toBeNull();
});
