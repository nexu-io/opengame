import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  AGENT_INLINE_COMPOSER_POPOVERS,
  HOME_INLINE_COMPOSER_POPOVERS,
  HOME_SETTINGS_POPOVERS,
  dismissComposerPopovers,
  isAnyComposerPopoverOpen,
  setComposerPopoverOpen,
  toggleComposerPopover,
  type AgentComposerPopover,
  type HomeComposerPopover,
} from '../web/src/components/common/composerPopover.ts';

describe('OPEND-8395: mutually exclusive composer popover state machine', () => {
  it('enforces single-active-popover exclusivity across Home + / @ / slash / settings triggers', () => {
    let state: HomeComposerPopover | null = null;

    // Open + menu, then click @ — + menu closes and @ opens exclusively.
    state = setComposerPopoverOpen(state, 'attach', true);
    assert.equal(state, 'attach');

    state = toggleComposerPopover(state, 'mention');
    assert.equal(state, 'mention');

    // A delayed close callback from the previously open portaled + Dropdown must NOT clobber @.
    state = setComposerPopoverOpen(state, 'attach', false);
    assert.equal(state, 'mention');

    // Open + menu while @ is open — @ closes and + opens exclusively.
    state = setComposerPopoverOpen(state, 'attach', true);
    assert.equal(state, 'attach');

    // Open / slash popover while + is open — + closes and / opens exclusively.
    state = toggleComposerPopover(state, 'slash');
    assert.equal(state, 'slash');

    // Toggle / again — closes cleanly.
    state = toggleComposerPopover(state, 'slash');
    assert.equal(state, null);
  });

  it('switches settings popover anchor cleanly between top status chip and bottom settings button', () => {
    let state: HomeComposerPopover | null = null;

    state = toggleComposerPopover(state, 'settings-chip');
    assert.equal(state, 'settings-chip');
    assert.equal(isAnyComposerPopoverOpen(state, HOME_SETTINGS_POPOVERS), true);

    // Clicking the bottom settings button while chip-anchored switches anchor without closing.
    state = toggleComposerPopover(state, 'settings-button');
    assert.equal(state, 'settings-button');
    assert.equal(isAnyComposerPopoverOpen(state, HOME_SETTINGS_POPOVERS), true);

    // Clicking the same bottom settings button toggles it closed.
    state = toggleComposerPopover(state, 'settings-button');
    assert.equal(state, null);
    assert.equal(isAnyComposerPopoverOpen(state, HOME_SETTINGS_POPOVERS), false);
  });

  it('keeps portaled popovers intact on inline outside-container dismissal', () => {
    // HomeView: attach Dropdown is portaled, mention/slash/settings are inline.
    assert.equal(dismissComposerPopovers<HomeComposerPopover>('attach', HOME_INLINE_COMPOSER_POPOVERS), 'attach');
    assert.equal(dismissComposerPopovers<HomeComposerPopover>('mention', HOME_INLINE_COMPOSER_POPOVERS), null);
    assert.equal(dismissComposerPopovers<HomeComposerPopover>('slash', HOME_INLINE_COMPOSER_POPOVERS), null);
    assert.equal(dismissComposerPopovers<HomeComposerPopover>('settings-chip', HOME_INLINE_COMPOSER_POPOVERS), null);
    assert.equal(dismissComposerPopovers<HomeComposerPopover>('settings-button', HOME_INLINE_COMPOSER_POPOVERS), null);

    // AgentPanel: settings Popover is portaled, attach/mention/slash are inline.
    assert.equal(dismissComposerPopovers<AgentComposerPopover>('settings', AGENT_INLINE_COMPOSER_POPOVERS), 'settings');
    assert.equal(dismissComposerPopovers<AgentComposerPopover>('attach', AGENT_INLINE_COMPOSER_POPOVERS), null);
    assert.equal(dismissComposerPopovers<AgentComposerPopover>('mention', AGENT_INLINE_COMPOSER_POPOVERS), null);
    assert.equal(dismissComposerPopovers<AgentComposerPopover>('slash', AGENT_INLINE_COMPOSER_POPOVERS), null);
  });
});

describe('OPEND-8394: settings selection closes only the settings popover', () => {
  it('closes settings popover when confirming permission/mode/aspect selection without clobbering other states', () => {
    let agentState: AgentComposerPopover | null = 'settings';
    agentState = setComposerPopoverOpen(agentState, 'settings', false);
    assert.equal(agentState, null);

    // Late close from settings must not dismiss an already-opened mention popover.
    agentState = 'mention';
    agentState = setComposerPopoverOpen(agentState, 'settings', false);
    assert.equal(agentState, 'mention');
  });
});
