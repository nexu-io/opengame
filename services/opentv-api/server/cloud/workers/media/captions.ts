function timestamp(ms: number) {
  const cs = Math.round(ms / 10);
  const two = (n: number) => String(n).padStart(2, '0');
  return Math.floor(cs / 360000) + ':' + two(Math.floor(cs / 6000) % 60) + ':' +
    two(Math.floor(cs / 100) % 60) + '.' + two(cs % 100);
}

export type Cue = { start: number; end: number; text: string };

// Only constant paths and styles enter the filter graph. Escape ASS overrides
// and prevent user text from opening a new dialogue or header.
export function captions(cues: Cue[], width: number, height: number) {
  return [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: ' + width, 'PlayResY: ' + height,
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ['Style: Default', 'Noto Sans CJK SC', Math.max(18, Math.round(height / 15)), '&H00FFFFFF', '&H00FFFFFF',
      '&H00000000', '&H80000000', -1, 0, 0, 0, 100, 100, 0, 0, 1, 1, 0, 2, 10, 10, Math.round(height * 0.08), 1].join(','),
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...cues.map(cue => {
      const text = cue.text.replace(/\\/g, '\\\u200b').replace(/\{/g, '\\{').replace(/\r\n?|\n/g, '\\N');
      return ['Dialogue: 0', timestamp(cue.start), timestamp(cue.end), 'Default', '', 0, 0, 0, '', text].join(',');
    }), '',
  ].join('\n');
}
