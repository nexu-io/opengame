import { expect, it } from 'vitest';
import { resolvePickerStudioId } from './chatStudioId';

it.each([
  ['super_agent', null, 'chat'],
  ['game', 'game', 'game'],
  ['motion', 'motion', 'video'],
  ['design', 'design', 'design'],
  ['design', 'website', 'website'],
  ['design', 'deck', 'slides'],
  ['design', 'document', 'document'],
  ['design', 'image', 'image'],
  ['design', 'poster', 'poster'],
  ['motion', 'audio', 'audio'],
  ['motion', 'media', 'video'],
  ['super_agent', 'coding', 'coding'],
  ['super_agent', 'research', 'research'],
  ['super_agent', 'visualization', 'visualization'],
] as const)('attributes new and restored conversations to %s for mode %s', (studioId, mode, intent) => {
  expect(resolvePickerStudioId(mode)).toBe(studioId);
  expect(resolvePickerStudioId(null, { intent })).toBe(studioId);
});

it('uses the explicit route before restored workspace intent', () => {
  const chat = { projectKind: 'workspace', intent: 'document' } as const;
  expect(resolvePickerStudioId(null, chat)).toBe('design');
  expect(resolvePickerStudioId('media', chat)).toBe('motion');
});
