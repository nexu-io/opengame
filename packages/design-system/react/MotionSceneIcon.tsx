type MotionScene = 'explain' | 'launch' | 'social' | 'logo' | 'type';

export function MotionSceneIcon({ scene }: { scene: MotionScene }) {
  const accent = 'var(--scene-icon-accent, currentColor)';
  return (
    <svg width="100%" height="100%" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
      {scene === 'explain' && (
        <>
          <path fillRule="evenodd" d="M2 9a5 5 0 1 0 10 0A5 5 0 1 0 2 9M5.6 9a1.4 1.4 0 1 0 2.8 0A1.4 1.4 0 1 0 5.6 9M13 7a5.6 5.6 0 1 0 11.2 0A5.6 5.6 0 1 0 13 7M17 7a1.6 1.6 0 1 0 3.2 0A1.6 1.6 0 1 0 17 7" />
          <path d="M4 16l16-2v9L4 24zM22 15l8-3v11l-8-2zM1 18h2v4H1z" />
          <path fill="var(--scene-icon-accent, var(--motion-bg))" d="M5.5 17l12-1.4-12 7z" />
          <path d="M8 30l4-5 4 5m-4-5v5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </>
      )}
      {scene === 'launch' && (
        <>
          <path fillRule="evenodd" d="M9 20C12 10 21 3 30 2c-1 10-8 18-18 21zM18 11a3.6 3.6 0 1 0 7.2 0 3.6 3.6 0 1 0-7.2 0" />
          <path fill={accent} d="M9 16l-6 1q3-6 9-6zM16 23l-1 6q6-3 6-9z" />
          <path d="M8 22l-5 5m7-3-7 7m9-5-3 3" stroke={accent} strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {scene === 'social' && (
        <>
          <path d="M16 5l-5 1-9 23h13l4-11" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" fill="none" />
          <path fill={accent} fillRule="evenodd" d="M17 2l12 2q2 .3 1.6 2.4L29 15q-.4 2-2.5 1.5L22 16l-4 3v-4l-3-.5q-2-.3-1.6-2.4l1.5-8.4Q15 1.7 17 2M22 8c-3-5-8 0-.9 5C29 11 26 5 22 8" />
        </>
      )}
      {scene === 'logo' && (
        <>
          <path d="M2 12L19 4l5 5L1 19z" />
          <path d="M9 16L11 26M23 10l1 8" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path fill={accent} d="M10 23l21-10-1 8-15 7z" />
        </>
      )}
      {scene === 'type' && (
        <>
          <path fillRule="evenodd" d="M1 27L12 6l5-2 2 21-4 .6-.4-5.8L7 22l-2.3 4.6zm8-9 5.3-1.6-.7-8z" />
          <path d="M21 16l9-4M21 20l10-4" fill="none" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}
