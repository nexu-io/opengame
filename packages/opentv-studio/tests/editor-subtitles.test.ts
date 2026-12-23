import assert from 'node:assert/strict';
import test from 'node:test';
import { countEditorSubtitles, extractNodeSubtitleCues } from '../web/src/utils/editorSubtitles.ts';

test('countEditorSubtitles reads data.subtitles, data.editorTimeline.subtitles, data.cues, and data.subtitlesSrt (OPEND-8699)', () => {
  assert.equal(countEditorSubtitles(undefined), 0);
  assert.equal(countEditorSubtitles({}), 0);

  // SuperAgent canvas_author writes top-level data.subtitles without editorTimeline.
  const authored = {
    subtitles: [
      { startSec: 0, endSec: 2.5, text: '第一句台词' },
      { startSec: 2.5, endSec: 5.0, text: '第二句台词' },
      { start: 5000, end: 7500, text: '毫秒格式字幕' },
    ],
  };
  assert.equal(countEditorSubtitles(authored), 3);
  const parsed = extractNodeSubtitleCues(authored);
  assert.equal(parsed[2]?.startSec, 5);
  assert.equal(parsed[2]?.endSec, 7.5);
  assert.equal(parsed[2]?.text, '毫秒格式字幕');

  // editorTimeline.subtitles takes precedence when populated.
  const withTimeline = {
    subtitles: [{ startSec: 0, endSec: 1, text: 'old' }],
    editorTimeline: {
      subtitles: [
        { id: 's1', startSec: 0, endSec: 1.5, text: 'timeline 1' },
        { id: 's2', startSec: 1.5, endSec: 3.0, text: 'timeline 2' },
      ],
    },
  };
  assert.equal(countEditorSubtitles(withTimeline), 2);
  assert.equal(extractNodeSubtitleCues(withTimeline)[0]?.id, 's1');

  // Raw SRT fallback.
  const srtNode = {
    subtitlesSrt: '1\n00:00:00,000 --> 00:00:02,000\n你好世界\n\n2\n00:00:02,500 --> 00:00:04,000\n第二句\n',
  };
  assert.equal(countEditorSubtitles(srtNode), 2);
  assert.equal(extractNodeSubtitleCues(srtNode)[1]?.text, '第二句');
});
