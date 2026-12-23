import { expect, it } from 'vitest';
import { clampSuperAgentViewerWidth, stackedArtifactViewerHeight } from './SuperAgentWorkspace';

// @vitest-environment happy-dom
it('lets the cloud Motion editor use the space left by a 320px chat on both compact and wide desktops', () => {
  expect(clampSuperAgentViewerWidth(10_000, 1176, 0, true)).toBe(855);
  expect(clampSuperAgentViewerWidth(10_000, 1920, 248, true)).toBe(1351);
  expect(clampSuperAgentViewerWidth(10_000, 1920, 0, true)).toBe(1599);
  expect(clampSuperAgentViewerWidth(1575, 1920, 0, true)).toBe(1575);
  expect(clampSuperAgentViewerWidth(10_000, 1920, 0)).toBe(1381);
});

it('clamps Artifact Viewer width against docked sidebar and center stream across viewport widths', () => {
  // 1280px screen with 240px docked sidebar + 1px resizer leaves 1039px; min center 300px caps viewer at 739px
  expect(clampSuperAgentViewerWidth(950, 1280, 240)).toBe(739);
  expect(clampSuperAgentViewerWidth(560, 1280, 240)).toBe(560);
  expect(clampSuperAgentViewerWidth(200, 1280, 240)).toBe(320);

  // 1000px mid-width screen with drawer sidebar (0 docked width): 72% cap = min(719, 699) = 699
  expect(clampSuperAgentViewerWidth(900, 1000, 0)).toBe(699);

  // Tight split (< 620 available) falls back to 55% proportional split without overflowing
  expect(clampSuperAgentViewerWidth(600, 600, 0)).toBe(329);
  expect(clampSuperAgentViewerWidth(100, 600, 0)).toBe(329);
  expect(clampSuperAgentViewerWidth(400, 420, 0)).toBe(240);
});

it('sizes the stacked Artifact Viewer within the available height', () => {
  expect(stackedArtifactViewerHeight(701, null)).toEqual({ min: 160, max: 480, value: 364 });
  expect(stackedArtifactViewerHeight(701, 20).value).toBe(160);
  expect(stackedArtifactViewerHeight(701, 600).value).toBe(480);
  expect(stackedArtifactViewerHeight(406, 350)).toEqual({ min: 141, max: 185, value: 185 });
  expect(stackedArtifactViewerHeight(301, 210)).toEqual({ min: 105, max: 126, value: 126 });
  expect(stackedArtifactViewerHeight(0, 400)).toEqual({ min: 0, max: 0, value: 0 });
});

it('gives an embedded Motion editor more height while respecting the chat and manual resizing', () => {
  expect(stackedArtifactViewerHeight(701, null, true)).toEqual({ min: 160, max: 480, value: 480 });
  expect(stackedArtifactViewerHeight(681, null, true).value).toBe(460);
  expect(stackedArtifactViewerHeight(701, 300, true).value).toBe(300);
});
