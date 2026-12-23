import { readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { captions, type Cue } from './captions.ts';
import type { Sandbox } from './runtime.ts';

// Never let an input select a playlist, concat script or network protocol.
const MEDIA_FORMAT_WHITELIST = 'mov,matroska,webm,mp3,wav,flac,aac,ogg,image2,png_pipe,jpeg_pipe,webp_pipe';
const STILL_IMAGE_FORMAT_RE = /^(?:image2|png_pipe|jpeg_pipe|webp_pipe)(?:,|$)/i;
const MP4_FORMAT_RE = /^mov(?:,|$)/i;
const SAFE_SANDBOX_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;
const DEFAULT_STILL_CLIP_DURATION_SEC = 3;

function input(s: Sandbox, file: string, extraBeforeInput: string[] = []) {
  return [...extraBeforeInput, '-protocol_whitelist', 'file,pipe', '-format_whitelist', MEDIA_FORMAT_WHITELIST,
    '-threads', s.config.threads, '-i', file];
}

function ffmpeg(s: Sandbox, files: Array<string | { file: string; extraBeforeInput?: string[] }>, args: string[]) {
  const { ffmpeg, filterThreads } = s.config;
  return s.run(ffmpeg, ['-nostdin', '-v', 'error', '-xerror', '-filter_threads', filterThreads,
    '-filter_complex_threads', filterThreads,
    ...files.flatMap(entry => typeof entry === 'string' ? input(s, entry) : input(s, entry.file, entry.extraBeforeInput)),
    ...args]);
}

type Stream = {
  codec_type: string;
  codec_name?: string;
  pix_fmt?: string;
  width: number;
  height: number;
  duration?: string;
  r_frame_rate?: string;
  time_base?: string;
  side_data_list?: { rotation?: number }[];
};

export async function probe(s: Sandbox, file: string) {
  const data = JSON.parse(await s.run(s.config.ffprobe, ['-v', 'error', '-of', 'json', '-show_entries',
    'format=duration,format_name:stream=codec_type,codec_name,pix_fmt,width,height,duration,r_frame_rate,time_base:stream_side_data=rotation',
    ...input(s, file)]));
  const video = (data.streams as Stream[]).find(stream => stream.codec_type === 'video');
  const audio = (data.streams as Stream[]).find(stream => stream.codec_type === 'audio');
  const hasAudio = Boolean(audio);
  const format = String(data.format.format_name);
  const rawDuration = Number(video?.duration ?? data.format?.duration);
  const isImage = Boolean(
    video
    && !hasAudio
    && (STILL_IMAGE_FORMAT_RE.test(format) || !Number.isFinite(rawDuration) || rawDuration <= 0),
  );
  const duration = isImage ? DEFAULT_STILL_CLIP_DURATION_SEC : rawDuration;
  if (!Number.isFinite(duration) || duration <= 0 || (!video && !hasAudio) ||
      (video && !(video.width > 0 && video.height > 0 && video.width * video.height <= 4096 * 2160))) {
    throw new Error('Invalid media');
  }
  // FFmpeg autorotates decoded frames. Report display dimensions for phone recordings.
  const rotated = video?.side_data_list?.some(data => Math.abs(data.rotation ?? 0) % 180 === 90);
  const hasRotation = Boolean(video?.side_data_list?.some(data => ((data.rotation ?? 0) % 360) !== 0));
  return {
    width: rotated ? video?.height : video?.width,
    height: rotated ? video?.width : video?.height,
    duration,
    hasAudio,
    format,
    isImage,
    ...(hasRotation ? { hasRotation } : {}),
    ...(video?.codec_name ? { videoCodec: video.codec_name } : {}),
    ...(video?.pix_fmt ? { pixFmt: video.pix_fmt } : {}),
    ...(video?.r_frame_rate ? { frameRate: video.r_frame_rate } : {}),
    ...(video?.time_base ? { videoTimeBase: video.time_base } : {}),
  };
}

type Probe = Awaited<ReturnType<typeof probe>>;

function canStreamCopyConcat(
  dir: string,
  clips: readonly { file: string; info: Probe }[],
  audio: readonly string[],
  cues: readonly Cue[],
): boolean {
  if (audio.length > 0 || cues.length > 0 || clips.length === 0) return false;
  const first = clips[0].info;
  if (
    first.isImage
    || !first.hasAudio
    || first.hasRotation
    || !first.width
    || !first.height
    || !MP4_FORMAT_RE.test(first.format)
    || first.videoCodec !== 'h264'
    || first.pixFmt !== 'yuv420p'
    || !first.frameRate
    || !first.videoTimeBase
  ) {
    return false;
  }
  return clips.every(({ file, info }) => {
    if (
      info.isImage
      || !info.hasAudio
      || info.hasRotation
      || !MP4_FORMAT_RE.test(info.format)
      || info.width !== first.width
      || info.height !== first.height
      || info.videoCodec !== first.videoCodec
      || info.pixFmt !== first.pixFmt
      || info.frameRate !== first.frameRate
      || info.videoTimeBase !== first.videoTimeBase
    ) {
      return false;
    }
    if (clips.length === 1) return true;
    // Only allow trusted direct sandbox filenames in generated concat lists (-safe 1).
    return dirname(file) === dir && SAFE_SANDBOX_FILENAME_RE.test(basename(file));
  });
}

async function tryStreamCopyStitch(
  s: Sandbox,
  clips: readonly { file: string; info: Probe }[],
  duration: number,
  outFile: string,
): Promise<Probe | null> {
  const concatList = join(s.dir, 'concat-fast.txt');
  try {
    if (clips.length === 1) {
      await ffmpeg(s, [clips[0].file], [
        '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1',
        '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        '-movflags', '+faststart', outFile,
      ]);
    } else {
      // Every clip was already downloaded into `s.dir` and validated via `probe()` with MEDIA_FORMAT_WHITELIST.
      // Stream-copy H.264 video (lossless, ~1-2s) while normalizing AAC audio across clip boundaries so
      // per-clip AAC priming padding never triggers non-monotonic DTS muxing errors.
      const lines = clips.map(clip => `file '${basename(clip.file)}'`);
      await writeFile(concatList, `${lines.join('\n')}\n`, 'utf8');
      await s.run(s.config.ffmpeg, [
        '-nostdin', '-v', 'error', '-xerror',
        '-protocol_whitelist', 'file,pipe',
        '-f', 'concat', '-safe', '1', '-i', concatList,
        '-map', '0:v:0', '-map', '0:a:0', '-map_metadata', '-1',
        '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        '-movflags', '+faststart', outFile,
      ]);
    }
    const copiedInfo = await probe(s, outFile);
    if (copiedInfo.width && copiedInfo.hasAudio && Math.abs(copiedInfo.duration - duration) <= Math.max(0.1, clips.length / 25)) {
      return copiedInfo;
    }
    await rm(outFile, { force: true }).catch(() => {});
    return null;
  } catch {
    // fail-open: fall back to normalized filter_complex + libx264 re-encode when stream copy fails.
    await rm(outFile, { force: true }).catch(() => {});
    return null;
  } finally {
    await rm(concatList, { force: true }).catch(() => {});
  }
}

export async function stitch(s: Sandbox, clips: { file: string; info: Probe }[], audio: string[], cues: Cue[]) {
  const { config, dir } = s;
  if (!clips.length || clips.length > config.maxClips) throw new Error('Invalid clip count');
  const duration = clips.reduce((sum, clip) => sum + clip.info.duration, 0);
  if (duration > config.maxDuration) throw new Error('Stitch duration exceeded');
  const { width, height } = clips[0].info;
  if (!width || !height || clips.some(clip => !clip.info.width)) throw new Error('Video required');
  const file = join(dir, 'export.mp4');

  let info: Probe | null = null;
  if (canStreamCopyConcat(dir, clips, audio, cues)) {
    info = await tryStreamCopyStitch(s, clips, duration, file);
  }

  if (!info) {
    const w = Math.ceil(width / 2) * 2;
    const h = Math.ceil(height / 2) * 2;
    const filters: string[] = [];
    const segments: string[] = [];
    const stereo = 'aformat=sample_rates=48000:channel_layouts=stereo';
    clips.forEach(({ info: clipInfo }, i) => {
      filters.push('[' + i + ':v:0]setpts=PTS-STARTPTS,trim=duration=' + clipInfo.duration +
        ',scale=' + w + ':' + h + ':force_original_aspect_ratio=decrease,pad=' + w + ':' + h +
        ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,format=yuv420p[v' + i + ']');
      const track = clipInfo.hasAudio ? '[' + i + ':a:0]' + stereo + ',asetpts=PTS-STARTPTS,apad' : 'anullsrc=r=48000:cl=stereo';
      filters.push(track + ',atrim=duration=' + clipInfo.duration + ',asetpts=PTS-STARTPTS[a' + i + ']');
      segments.push('[v' + i + '][a' + i + ']');
    });
    filters.push(segments.join('') + 'concat=n=' + clips.length + ':v=1:a=1[video][original]');
    if (audio.length) {
      const tracks = audio.map((_, i) => {
        filters.push('[' + (i + clips.length) + ':a:0]' + stereo + ',asetpts=PTS-STARTPTS[extra' + i + ']');
        return '[extra' + i + ']';
      });
      filters.push('[original]' + tracks.join('') + 'amix=inputs=' + (tracks.length + 1) + ':duration=first[mix]');
    }
    if (cues.length) {
      await writeFile(join(dir, 'captions.ass'), captions(cues, w, h));
      if (config.fontDir) await symlink(config.fontDir, join(dir, 'fonts'), 'dir');
      filters.push('[video]ass=captions.ass' + (config.fontDir ? ':fontsdir=fonts' : '') + '[captioned]');
    }
    const clipInputs = clips.map(c =>
      c.info.isImage
        ? { file: c.file, extraBeforeInput: ['-loop', '1', '-t', String(c.info.duration)] }
        : c.file,
    );
    await ffmpeg(s, [...clipInputs, ...audio], ['-filter_complex', filters.join(';'),
      '-map', cues.length ? '[captioned]' : '[video]', '-map', audio.length ? '[mix]' : '[original]',
      '-map_metadata', '-1', '-t', String(duration), '-c:v', 'libx264', '-preset', config.stitchPreset,
      '-threads', config.threads,
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file]);
    info = await probe(s, file);
    if (!info.width || !info.hasAudio || Math.abs(info.duration - duration) > Math.max(0.1, clips.length / 25)) {
      throw new Error('Incomplete export');
    }
  }

  const cover = join(dir, 'cover.jpg');
  await ffmpeg(s, [file], ['-frames:v', '1', '-threads', config.threads, cover]);
  return { file, cover, info };
}

// A bounded contact sheet spans the first frame through the final fraction of a second.
// Keep the legacy 12-frame clock for already queued media jobs during a rolling deploy.
export function contactPlan(seconds: number, frameCount = seconds < 90 ? 16 : seconds < 300 ? 24 : 32) {
  const last = frameCount === 12 ? seconds * 11 / 12 : seconds - Math.min(0.4, seconds / frameCount);
  const frameTimes = Array.from({ length: frameCount }, (_, i) => +(i * last / (frameCount - 1)).toFixed(3));
  return { columns: 4, frameCount, last, frameTimes };
}

export async function extractFrames(s: Sandbox, file: string, info: Probe, start = 0, end = info.duration, readVideo = false) {
  if (!info.width || info.isImage || !/^(mov|matroska)(,|$)/.test(info.format)) {
    throw new Error('Unsupported source video');
  }
  if (!(start >= 0 && end > start && end <= info.duration)) throw new Error('Invalid source range');
  // Limit the requested interval, never truncate it or silently lose the reader clips.
  if (end - start > s.config.maxDuration || (readVideo && !readerWindows(end - start).length)) throw new Error('VIDEO_RANGE_TOO_LONG');
  const sheet = join(s.dir, 'contact.jpg');
  // Seek before decoding so a short excerpt at the end does not decode the whole source.
  const range = start || end < info.duration ? ['-ss', String(start), '-t', String(end - start)] : [];
  const { columns, frameCount, last } = contactPlan(end - start);
  const cell = info.height && info.height > info.width ? '180:320' : '320:180';
  const rate = 'setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1,fps=' + (frameCount - 1) + '/' + last +
    ':start_time=0:round=up,trim=end_frame=' + frameCount;
  await ffmpeg(s, [{ file, extraBeforeInput: range }], ['-filter_complex', '[0:v:0]' + rate +
    ',scale=' + cell + ':force_original_aspect_ratio=decrease,pad=' + cell + ':(ow-iw)/2:(oh-ih)/2,split[frames][tiles];' +
    '[tiles]tile=' + columns + 'x' + frameCount / columns + '[sheet]',
    '-map', '[frames]', '-frames:v', String(frameCount), '-threads', s.config.threads,
    join(s.dir, 'frame-%02d.jpg'), '-map', '[sheet]', '-frames:v', '1', '-threads', s.config.threads, sheet]);
  const frames = (await readdir(s.dir)).filter(name => /^frame-\d+\.jpg$/.test(name)).sort();
  if (frames.length !== frameCount) throw new Error('Missing video frames');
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
  await ffmpeg(s, [{ file, extraBeforeInput: ['-ss', String(start)] }], ['-t', String(duration), '-map', '0:v:0', '-map', '0:a:0?',
    '-map_metadata', '-1', '-vf', 'fps=' + fps + ':eof_action=pass,scale=' + side + ':' + side +
      ':force_original_aspect_ratio=decrease:force_divisible_by=2',
    '-c:v', 'libx264', '-threads', s.config.threads, '-preset', 'veryfast', '-crf', '26',
    '-maxrate', rate + 'k', '-bufsize', rate * 2 + 'k', '-pix_fmt', 'yuv420p',
    '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart', path]);
  return path;
}
