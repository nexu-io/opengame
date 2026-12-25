import type { ComposerSnapshot } from './ComposerPromptEditor';

export type ComposerExample = {
  source: 'game' | 'suggestion' | 'template' | 'appended';
  text: string;
  addedBreak?: boolean;
};

export function hasUntouchedExample(draft: ComposerSnapshot, example: ComposerExample): boolean {
  if (example.source === 'appended') {
    return draft.text.endsWith('\n' + example.text) || draft.text === example.text;
  }
  return !draft.mentions.length && draft.text === example.text;
}

// Only remove the exact text inserted by the picker. The user may have edited the lines above it.
export function manualDraft(draft: ComposerSnapshot, example: ComposerExample | null): ComposerSnapshot {
  if (!example || !hasUntouchedExample(draft, example)) return draft;
  if (draft.text === example.text) return { text: '', segments: [], mentions: [] };

  const length = example.text.length + (example.addedBreak ? 1 : 0);
  const segments = draft.segments.slice();
  const last = segments.at(-1);
  // Lexical merges consecutive text, including paragraph breaks, into the final text segment.
  if (last?.type !== 'text' || last.text.length < length) return draft;
  if (last.text.length === length) segments.pop();
  else segments[segments.length - 1] = { type: 'text', text: last.text.slice(0, -length) };
  return { ...draft, text: draft.text.slice(0, -length), segments };
}

export function planExample(
  draft: ComposerSnapshot,
  example: ComposerExample | null,
  next: string,
  action: 'append' | 'remix' | 'template',
) {
  // Only a template chosen in this editor can replace its own example. Returned text is user content.
  if (action === 'template') {
    const replaceable = example?.source === 'template' && hasUntouchedExample(draft, example);
    if (draft.mentions.length || (draft.text.trim() && !replaceable)) return null;
    return { source: 'template' } as const;
  }
  const manual = manualDraft(draft, example);
  if (!manual.text.trim() && !manual.mentions.length) {
    return { source: action === 'remix' ? 'game' : 'suggestion' } as const;
  }
  // A normal game remix keeps the user's draft as-is. Home and studio examples add a line.
  const append = action === 'append';
  if (!append && manual === draft) return null;
  const addedBreak = !manual.text.endsWith('\n');
  const suffix = append ? (addedBreak ? '\n' : '') + next : '';
  return {
    source: 'structured',
    example: append ? { source: 'appended' as const, text: next, addedBreak } : null,
    text: manual.text + suffix,
    segments: [...manual.segments, ...(suffix ? [{ type: 'text' as const, text: suffix }] : [])],
    mentions: manual.mentions,
  } as const;
}
