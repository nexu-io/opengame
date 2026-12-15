// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { setPrivateSwrIdentity } from './swrCache';
import { useDraftEdit } from './useDraftEdit';

const track = vi.hoisted(() => vi.fn(() => 'queued'));
vi.mock('./trackingV2', () => ({ trackV2DraftEdited: track }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('keeps one reservation through renders, discards stale callbacks and never crosses task or account boundaries', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  let current!: ReturnType<typeof useDraftEdit>;
  function Harness({ scope, active }: { scope: string; active: boolean }) {
    current = useDraftEdit(scope, { studio: 'design', workType: 'design' }, active);
    return <textarea onChange={current.onInput} onCompositionEnd={current.onCompositionEnd} />;
  }
  const render = (scope: string, active = true) => act(() => root.render(<Harness scope={scope} active={active} />));
  onTestFinished(() => {
    act(() => root.unmount());
    setPrivateSwrIdentity(null);
  });
  setPrivateSwrIdentity({ userId: 'a', workspaceId: '1' });
  render('task-a');
  const stale = current;
  current.edit('selection');
  render('task-a');
  current.edit('text');
  expect(track).toHaveBeenCalledTimes(1);
  render('task-b', false);
  stale.edit('attachment');
  current.edit('attachment');
  expect(current.takeRequestId()).toBeUndefined();
  render('task-b');
  stale.edit('attachment');
  expect(track).toHaveBeenCalledTimes(1);
  current.edit('attachment');
  const priorAccount = current;
  act(() => { setPrivateSwrIdentity({ userId: 'a', workspaceId: '2' }); });
  priorAccount.edit('attachment');
  expect(current.takeRequestId()).toBeUndefined();
  current.edit('text');
  act(() => { setPrivateSwrIdentity({ userId: 'b', workspaceId: '2' }); });
  expect(current.takeRequestId()).toBeUndefined();
  current.edit('selection');
  const id = current.takeRequestId();
  expect(id).toBeTruthy();
  expect(current.takeRequestId()).toBeUndefined();
  expect(track.mock.calls.map(([props]) => props.input_kind)).toEqual(['selection', 'attachment', 'text', 'selection']);
  expect(track.mock.calls.at(-1)?.[0]).toEqual({ draft_id: id, input_kind: 'selection' });
});
