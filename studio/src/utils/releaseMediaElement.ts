/**
 * Stops playback and detaches the media pipeline on unmount or slide change so
 * Chromium releases hardware video decoders and buffered frame memory immediately.
 */
export function releaseMediaElement(element: HTMLMediaElement | null | undefined): void {
  if (!element) return;
  try {
    element.pause();
    element.removeAttribute('src');
    element.load();
  } catch {
    /* ignore detached or simulated DOM media errors */
  }
}

/**
 * Ensures a media element has its `src` attached (recovering from React StrictMode
 * effect cleanup or dependency transitions where `releaseMediaElement` stripped `src`),
 * and returns a cleanup callback that releases the media pipeline on unmount.
 */
export function bindMediaElementSource(
  element: HTMLMediaElement | null | undefined,
  src: string | null | undefined,
  options?: { autoPlay?: boolean },
): () => void {
  if (!element) return () => {};
  if (src) {
    try {
      if (element.getAttribute('src') !== src) {
        element.setAttribute('src', src);
        element.load();
        if (options?.autoPlay) {
          void element.play()?.catch?.(() => {});
        }
      }
    } catch {
      /* ignore detached or simulated DOM media errors */
    }
  }
  return () => releaseMediaElement(element);
}
