import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { deriveInteractiveHubStoriesState } from '../web/src/components/interactive/interactiveHubState.ts';

describe('OPEND-8521: InteractiveHubView CLS-free loading and hero CTA state', () => {
  it('reserves my-stories skeleton and keeps featured CTA secondary while stories are loading', () => {
    const state = deriveInteractiveHubStoriesState(undefined, false);
    assert.deepEqual(state, {
      storiesLoading: true,
      showMyStoriesSection: true,
      showResumeSkeleton: true,
      featuredCtaVariant: 'secondary',
    });
  });

  it('promotes featured CTA to primary and hides my-stories section when user has zero stories', () => {
    const state = deriveInteractiveHubStoriesState([], false);
    assert.deepEqual(state, {
      storiesLoading: false,
      showMyStoriesSection: false,
      showResumeSkeleton: false,
      featuredCtaVariant: 'primary',
    });
  });

  it('keeps featured CTA secondary and renders my-stories cards when stories exist', () => {
    const state = deriveInteractiveHubStoriesState([{ id: 'story-1' }], false);
    assert.deepEqual(state, {
      storiesLoading: false,
      showMyStoriesSection: true,
      showResumeSkeleton: false,
      featuredCtaVariant: 'secondary',
    });
  });

  it('exposes retry section and restores featured CTA on load error', () => {
    const state = deriveInteractiveHubStoriesState(undefined, true);
    assert.deepEqual(state, {
      storiesLoading: false,
      showMyStoriesSection: true,
      showResumeSkeleton: false,
      featuredCtaVariant: 'primary',
    });
  });
});
