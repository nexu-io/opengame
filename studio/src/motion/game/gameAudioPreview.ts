/**
 * Audio file & Blob reader helpers for quick-remix custom / AI-generated BGM tracks.
 */
import { MAX_REMIX_AUDIO_BYTES } from '../../../../shared/game-audio-packs';

const AUDIO_EXT_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  webm: 'audio/webm',
};

const SUPPORTED_AUDIO_MIME_RE = /^audio\/(mpeg|mp3|wav|wave|x-wav|ogg|mp4|x-m4a|m4a|aac|webm)$/i;

export type ReadAudioError = 'too_large' | 'unsupported' | 'failed';

/** Converts an audio Blob into a `data:audio/...;base64,...` URL within `MAX_REMIX_AUDIO_BYTES`. */
export function blobToAudioDataUrl(blob: Blob, fallbackMime = 'audio/mpeg'): Promise<string> {
  return new Promise((resolve, reject) => {
    if (blob.size <= 0) {
      reject(new Error('unsupported' satisfies ReadAudioError));
      return;
    }
    if (blob.size > MAX_REMIX_AUDIO_BYTES) {
      reject(new Error('too_large' satisfies ReadAudioError));
      return;
    }
    const cleanType = (blob.type || '').split(';')[0].trim();
    const mime = SUPPORTED_AUDIO_MIME_RE.test(cleanType) ? cleanType : fallbackMime;
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('failed' satisfies ReadAudioError));
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      const comma = raw.indexOf(',');
      if (comma < 0) {
        reject(new Error('failed' satisfies ReadAudioError));
        return;
      }
      resolve(`data:${mime};base64,${raw.slice(comma + 1)}`);
    };
    reader.readAsDataURL(blob);
  });
}

/** Reads a user-picked audio file as a `data:audio/...;base64,...` URL within `MAX_REMIX_AUDIO_BYTES`. */
export async function readAudioFileAsDataUrl(file: File): Promise<{ dataUrl: string; name: string }> {
  if (file.size <= 0) throw new Error('unsupported' satisfies ReadAudioError);
  if (file.size > MAX_REMIX_AUDIO_BYTES) throw new Error('too_large' satisfies ReadAudioError);
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const cleanType = (file.type || '').split(';')[0].trim();
  const inferredMime = SUPPORTED_AUDIO_MIME_RE.test(cleanType) ? cleanType : AUDIO_EXT_MIME[ext];
  if (!inferredMime) throw new Error('unsupported' satisfies ReadAudioError);
  const dataUrl = await blobToAudioDataUrl(file, inferredMime);
  return { dataUrl, name: file.name };
}
