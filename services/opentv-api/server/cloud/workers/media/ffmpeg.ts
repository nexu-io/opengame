import { readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { captions, type Cue } from './captions.ts';
import type { Sandbox } from './runtime.ts';

// Never let an input select a playlist, concat script or network protocol.
function input(s: Sandbox, file: string) {
  return ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm,mp3,wav,flac,aac,ogg',
    '-threads', s.config.threads, '-i', file];
}

function ffmpeg(s: Sandbox, files: string[], args: string[]) {
  const { ffmpeg, filterThreads } = s.config;
  return s.run(ffmpeg, ['-nostdin', '-v', 'error', '-xerror', '-filter_threads', filterThreads,
    '-filter_complex_threads', filterThreads, ...files.flatMap(file => input(s, file)), ...args]);
}

type Stream = { codec_type: string; width: number; height: number; duration?: string };

export async function probe(s: Sandbox, file: string) {
  const data = JSON.parse(await s.run(s.config.ffprobe, ['-v', 'error', '-of', 'json', '-show_entries',
    'format=duration,format_name:stream=codec_type,width,height,duration', ...input(s, file)]));
  const video = (data.streams as Stream[]).find(stream => stream.codec_type === 'video');
  const hasAudio = (data.streams as Stream[]).some(stream => stream.codec_type === 'audio');
  const duration = Number(video?.duration ?? data.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || (!video && !hasAudio) ||
      (video && !(video.width > 0 && video.height > 0 && video.width * video.height <= 4096 * 2160))) {
    throw new Error('Invalid media');
  }
  return { width: video?.width, height: video?.height, duration, hasAudio, format: String(data.format.format_name) };
}

type Probe = Awaited<ReturnType<typeof probe>>;

export async function stitch(
  s: Sandbox,
  clips: { file: string; info: Probe }[],
  audio: string[],
  cues: Cue[],
  bgmAudio: string[] = [],
) {
  const { config, dir } = s;
  if (!clips.length || clips.length > config.maxClips) throw new Error('Invalid clip count');
  const duration = clips.reduce((sum, clip) => sum + clip.info.duration, 0);
  if (duration > config.maxDuration) throw new Error('Stitch duration exceeded');
  const { width, height } = clips[0].info;
  if (!width || !height || clips.some(clip => !clip.info.width)) throw new Error('Video required');
  const w = Math.ceil(width / 2) * 2;
  const h = Math.ceil(height / 2) * 2;
  const filters: string[] = [];
  const segments: string[] = [];
  const stereo = 'aformat=sample_rates=48000:channel_layouts=stereo';
  clips.forEach(({ info }, i) => {
    filters.push('[' + i + ':v:0]setpts=PTS-STARTPTS,trim=duration=' + info.duration +
      ',scale=' + w + ':' + h + ':force_original_aspect_ratio=decrease,pad=' + w + ':' + h +
      ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,format=yuv420p[v' + i + ']');
    const track = info.hasAudio ? '[' + i + ':a:0]' + stereo + ',asetpts=PTS-STARTPTS,apad' : 'anullsrc=r=48000:cl=stereo';
    filters.push(track + ',atrim=duration=' + info.duration + ',asetpts=PTS-STARTPTS[a' + i + ']');
    segments.push('[v' + i + '][a' + i + ']');
  });
  filters.push(segments.join('') + 'concat=n=' + clips.length + ':v=1:a=1[video][original]');

  const hasExtraAudio = audio.length > 0 || bgmAudio.length > 0;
  const hasVoiceOrClipAudio = audio.length > 0 || clips.some(c => c.info.hasAudio);
  if (hasExtraAudio) {
    const mixInputs: string[] = ['[original]'];
    if (audio.length === 1) {
      filters.push('[' + clips.length + ':a:0]' + stereo + ',asetpts=PTS-STARTPTS[vo0]');
      mixInputs.push('[vo0]');
    } else if (audio.length > 1) {
      // Concatenate sequential voiceover/dialogue tracks end-to-end instead of talking over each other.
      const voLabels = audio.map((_, i) => {
        filters.push('[' + (i + clips.length) + ':a:0]' + stereo + ',asetpts=PTS-STARTPTS[vo' + i + ']');
        return '[vo' + i + ']';
      });
      filters.push(voLabels.join('') + 'concat=n=' + audio.length + ':v=0:a=1[voseq]');
      mixInputs.push('[voseq]');
    }
    bgmAudio.forEach((_, i) => {
      const idx = clips.length + audio.length + i;
      const gain = hasVoiceOrClipAudio ? ',volume=0.25' : ',volume=0.8';
      filters.push(
        '[' + idx + ':a:0]' + stereo + ',aloop=loop=-1:size=2000000000,atrim=duration=' + duration
        + ',asetpts=PTS-STARTPTS' + gain + '[bgm' + i + ']',
      );
      mixInputs.push('[bgm' + i + ']');
    });
    filters.push(mixInputs.join('') + 'amix=inputs=' + mixInputs.length + ':duration=first:normalize=0[mix]');
  }
  if (cues.length) {
    await writeFile(join(dir, 'captions.ass'), captions(cues, w, h));
    if (config.fontDir) await symlink(config.fontDir, join(dir, 'fonts'), 'dir');
    filters.push('[video]ass=captions.ass' + (config.fontDir ? ':fontsdir=fonts' : '') + '[captioned]');
  }
  const file = join(dir, 'export.mp4');
  await ffmpeg(s, [...clips.map(c => c.file), ...audio, ...bgmAudio], ['-filter_complex', filters.join(';'),
    '-map', cues.length ? '[captioned]' : '[video]', '-map', hasExtraAudio ? '[mix]' : '[original]',
    '-map_metadata', '-1', '-t', String(duration), '-c:v', 'libx264', '-threads', config.threads,
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file]);
  const info = await probe(s, file);
  if (!info.width || !info.hasAudio || Math.abs(info.duration - duration) > Math.max(0.1, clips.length / 25)) {
    throw new Error('Incomplete export');
  }
  const cover = join(dir, 'cover.jpg');
  await ffmpeg(s, [file], ['-frames:v', '1', '-threads', config.threads, cover]);
  return { file, cover, info };
}

export async function extractFrames(s: Sandbox, file: string, info: Probe, start = 0, end = info.duration) {
  if (!info.width || !/^(mov|matroska)(,|$)/.test(info.format) || info.duration > s.config.maxDuration) {
    throw new Error('Unsupported source video');
  }
  const sheet = join(s.dir, 'contact.jpg');
  const range = start || end < info.duration ? 'trim=start=' + start + ':end=' + end + ',setpts=PTS-STARTPTS,' : '';
  const rate = range + 'fps=12/' + (end - start) + ':start_time=0:round=up';
  await ffmpeg(s, [file], ['-filter_complex', '[0:v:0]' + rate +
    ',scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2,split[frames][tiles];' +
    '[tiles]tile=4x3[sheet]', '-map', '[frames]', '-frames:v', '12', '-threads', s.config.threads,
    join(s.dir, 'frame-%02d.jpg'), '-map', '[sheet]', '-frames:v', '1', '-threads', s.config.threads, sheet]);
  const frames = (await readdir(s.dir)).filter(name => /^frame-\d+\.jpg$/.test(name)).sort();
  if (!frames.length) throw new Error('Missing video frames');
  return { sheet, frames };
}

// Keep one source clock. Overlap at boundaries so that a reply or moving
// hand at the cut is available to both readers. Never truncate the ending.
export function readerWindows(seconds: number) {
  const count = Math.ceil(seconds / 300);
  if (!Number.isFinite(seconds) || seconds <= 0 || count > 6) return [];
  return Array.from({ length: count }, (_, i) => ({
    start: Math.max(0, seconds * i / count - 2), end: seconds * (i + 1) / count,
  }));
}

export async function encodeWindow(s: Sandbox, file: string, start: number, end: number) {
  const duration = end - start;
  const rate = Math.max(40, Math.min(460, Math.floor(6 * 1024 ** 2 * 8 * 0.85 / duration / 1000) - 35));
  const side = rate > 140 ? 640 : 480;
  // Bound the MP4 time base. An arbitrary decimal rate can turn into a
  // fraction with a huge numerator and overflow packet offsets when muxing.
  const fps = Math.round(Math.min(3, Math.max(1, 440 / duration)) * 100) + '/100';
  const path = join(s.dir, 'reader-' + start + '.mp4');
  await ffmpeg(s, [file], ['-ss', String(start), '-t', String(duration), '-map', '0:v:0', '-map', '0:a:0?',
    '-map_metadata', '-1', '-vf', 'fps=' + fps + ':eof_action=pass,scale=' + side + ':' + side +
      ':force_original_aspect_ratio=decrease:force_divisible_by=2',
    '-c:v', 'libx264', '-threads', s.config.threads, '-preset', 'veryfast', '-crf', '26',
    '-maxrate', rate + 'k', '-bufsize', rate * 2 + 'k', '-pix_fmt', 'yuv420p',
    '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart', path]);
  return path;
}
