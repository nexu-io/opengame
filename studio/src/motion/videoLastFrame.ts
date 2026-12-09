/**
 * Extract the final frame of a same-origin library video into a JPEG File so the
 * creator can seamlessly continue into the next shot using First-Frame generation.
 */
export async function captureVideoLastFrame(videoUrl: string, assetName: string, timeoutMs = 12000): Promise<File> {
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';

  const waitForEvent = (eventName: string, check?: () => boolean) => new Promise<void>((resolve, reject) => {
    if (check?.()) { resolve(); return; }
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeEventListener(eventName, onOk);
      video.removeEventListener('error', onErr);
      if (err) reject(err);
      else resolve();
    };
    const onOk = () => finish();
    const onErr = () => finish(new Error('Could not decode video for frame extraction.'));
    const timer = window.setTimeout(() => finish(new Error('Timed out while reading the video last frame.')), timeoutMs);
    video.addEventListener(eventName, onOk, { once: true });
    video.addEventListener('error', onErr, { once: true });
  });

  try {
    video.src = videoUrl;
    video.load();
    await waitForEvent('loadedmetadata', () => video.readyState >= 1);

    const duration = video.duration;
    const targetTime = Number.isFinite(duration) && duration > 0.15 ? Math.max(0, duration - 0.12) : 0;
    if (targetTime > 0 && Math.abs(video.currentTime - targetTime) > 0.01) {
      const seeked = waitForEvent('seeked');
      video.currentTime = targetTime;
      await seeked;
    } else if (video.readyState < 2) {
      await waitForEvent('loadeddata', () => video.readyState >= 2);
    }

    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) {
      throw new Error('Video dimensions are unavailable for last-frame capture.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable.');
    ctx.drawImage(video, 0, 0, width, height);

    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('Could not encode the extracted video frame.');

    const base = assetName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-|-$/g, '') || 'video';
    return new File([blob], `${base}-last-frame.jpg`, { type: 'image/jpeg' });
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}
