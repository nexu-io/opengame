interface SilentSignInAttempt {
  txCookieValue: string | null;
}

export function parseSilentSignInAttempt(raw: string | undefined): SilentSignInAttempt {
  const fallback: SilentSignInAttempt = { txCookieValue: null };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as { tx?: unknown };
    return {
      txCookieValue: typeof parsed.tx === 'string' && parsed.tx ? parsed.tx : null,
    };
  } catch {
    return fallback;
  }
}
