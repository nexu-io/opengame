import { expect, it } from 'vitest';
import { manualDraft, type ComposerExample } from './composerExample';
import type { ComposerSnapshot } from './ComposerPromptEditor';

const snapshot = (text: string): ComposerSnapshot => ({
  text, segments: [{ type: 'text', text }], mentions: [],
});
const example: ComposerExample = { source: 'appended', text: 'First line.\nSecond line.', addedBreak: true };

it('keeps the latest edits above an untouched multiline prompt', () => {
  const manual = 'Updated colors.\nAdd an intro.';
  expect(manualDraft(snapshot(manual + '\n' + example.text), example)).toEqual(snapshot(manual));
});

it('preserves a newline that was part of the original draft', () => {
  const manual = 'Keep this line.\n';
  expect(manualDraft(snapshot(manual + example.text), { ...example, addedBreak: false })).toEqual(snapshot(manual));
});

it('leaves edited or manually typed example text alone', () => {
  const edited = snapshot('Draft.\n' + example.text + ' With shadows.');
  expect(manualDraft(edited, example)).toBe(edited);
  const typed = snapshot(example.text);
  expect(manualDraft(typed, null)).toBe(typed);
});
