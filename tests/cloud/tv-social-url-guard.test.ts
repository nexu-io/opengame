import assert from 'node:assert/strict';
import test from 'node:test';
import { tvAdaptationHandoff } from '../../shared/tv-adaptation-handoff.ts';
import { evaluateBlockedSocialVideoTurn } from '../../gateway/cloud/pilot/social-url-guard.ts';

test('evaluateBlockedSocialVideoTurn intercepts anti-bot social links in 0ms for TV/video-adapt intents', () => {
  const douyin = evaluateBlockedSocialVideoTurn({
    text: '帮我扒一下这条抖音爆款短剧链接并改编重拍：https://v.douyin.com/iY8k9Test123/',
  });
  assert.ok(douyin, 'Douyin short link with adaptation intent must be intercepted');
  assert.equal(douyin.code, 'SOCIAL_VIDEO_URL_UNSUPPORTED');
  assert.equal(douyin.actionRequired, 'upload_local_mp4');
  assert.equal(douyin.platform, 'douyin');
  assert.equal(douyin.url, 'https://v.douyin.com/iY8k9Test123/');
  assert.match(douyin.message, /抖音/);
  assert.match(douyin.message, /v\.douyin\.com\/iY8k9Test123/);
  assert.match(douyin.message, /\.mp4/i);

  const xhsInTvChat = evaluateBlockedSocialVideoTurn({
    text: '看看这条https://xhslink.com/a/abc12345，帮我拉片拆解',
    isTvConversation: true,
  });
  assert.ok(xhsInTvChat, 'Xiaohongshu link inside an active TV conversation must be intercepted');
  assert.equal(xhsInTvChat.platform, 'xiaohongshu');
  assert.equal(xhsInTvChat.url, 'https://xhslink.com/a/abc12345');

  const youtubeEn = evaluateBlockedSocialVideoTurn({
    text: 'Please remake and break down this short drama: https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  });
  assert.ok(youtubeEn, 'English YouTube remake prompt must return English guidance');
  assert.equal(youtubeEn.platform, 'youtube');
  assert.match(youtubeEn.message, /Upload the local MP4 file/i);
  assert.doesNotMatch(youtubeEn.message, /抖音/);
});

test('evaluateBlockedSocialVideoTurn avoids false positives on direct MP4s, uploaded videos, and non-TV Design/Game chats', () => {
  // Direct MP4 URL passes through untouched
  assert.equal(
    evaluateBlockedSocialVideoTurn({
      text: '帮我拆解这个直链视频 https://cdn.example.com/clips/trailer.mp4',
      isTvConversation: true,
    }),
    null,
  );

  // User already attached a local MP4 file (or video-modality asset) alongside a reference link -> let Pilot handle it
  assert.equal(
    evaluateBlockedSocialVideoTurn({
      text: '已下载原片并上传，来源 https://v.douyin.com/iY8k9Test123/，帮我拆解改编',
      isTvConversation: true,
      attachments: [{ kind: 'upload', title: 'source-clip.mp4', mimeType: 'video/mp4' }],
    }),
    null,
  );
  assert.equal(
    evaluateBlockedSocialVideoTurn({
      text: '已选视频资产，参考 https://www.bilibili.com/video/BV1xx411c7mD 改编',
      isTvConversation: true,
      attachments: [{ kind: 'media-asset', title: '参考片段', modality: 'video' }],
    }),
    null,
  );

  // Design or Game prompt mentioning a YouTube/Bilibili URL without video-scraping intent -> pass through
  assert.equal(
    evaluateBlockedSocialVideoTurn({
      text: 'Design a dark product landing page inspired by the palette on https://www.bilibili.com/video/BV1xx411c7mD',
      mode: 'design',
      intent: 'design',
      isTvConversation: false,
    }),
    null,
  );
  assert.equal(
    evaluateBlockedSocialVideoTurn({
      text: 'Design an adaptive landing page inspired by https://www.youtube.com/watch?v=abc',
      mode: 'design',
      intent: 'design',
      isTvConversation: false,
    }),
    null,
  );
  assert.equal(
    evaluateBlockedSocialVideoTurn({
      text: 'Create a storyboard UI page referencing https://www.youtube.com/watch?v=abc',
      mode: 'design',
      intent: 'design',
      isTvConversation: false,
    }),
    null,
  );
  assert.equal(
    evaluateBlockedSocialVideoTurn({
      text: 'Add a community link to https://www.youtube.com/watch?v=dQw4w9WgXcQ in the game credits screen',
      mode: 'game',
      intent: 'game',
      isTvConversation: false,
    }),
    null,
  );
});

test('evaluateBlockedSocialVideoTurn inserts user URLs literally without interpreting $& / $$ / $` replacement patterns', () => {
  const trickyUrl = 'https://www.youtube.com/watch?v=abc&$filter=1&$&x&$$y&$`z';
  const hit = evaluateBlockedSocialVideoTurn({
    text: `Please remake and break down: ${trickyUrl}`,
  });
  assert.ok(hit);
  assert.equal(hit.url, trickyUrl);
  assert.ok(hit.message.includes(trickyUrl), 'guidance must preserve literal $&, $$, $` characters in URL');
  assert.doesNotMatch(hit.message, /\{url\}/);
});

test('only a TV adaptation launch with one supported page can request scoped platform import', () => {
  const source = 'https://www.bilibili.com/video/BV1vLtj65EvB?x=1';
  const launch = { mode: 'tv', tvHandoff: tvAdaptationHandoff(undefined, '16:9'), text: '帮我改编这个短剧 ' + source };
  assert.equal(evaluateBlockedSocialVideoTurn(launch), null);
  for (const changes of [
    { mode: 'motion' }, { tvHandoff: undefined }, { tvHandoff: 'adapt_drama' },
    { tvHandoff: tvAdaptationHandoff({ list: true }) },
    { tvHandoff: tvAdaptationHandoff({ blobSha256: 'c'.repeat(64) }) },
    { attachments: [{ kind: 'document' }] },
    { text: launch.text + ' https://example.test' },
    { text: 'https://www.bilibili.com:8443/video/BV1vLtj65EvB' },
    { text: 'https://www.bilibili.com/path/sample.mp4' },
    { text: 'https://cdn.bilivideo.com/path/asset' },
  ]) {
    assert.equal(evaluateBlockedSocialVideoTurn({ ...launch, ...changes })?.code,
      'SOCIAL_VIDEO_URL_UNSUPPORTED', JSON.stringify(changes));
  }
});
