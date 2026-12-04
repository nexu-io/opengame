const SINGLE_BYTE_RANGE = /^bytes=(\d*)-(\d*)$/i;

/** A single HTTP byte range, with an exclusive end suitable for Buffer.subarray. */
export function singleByteRange(header: string, size: number) {
  const match = SINGLE_BYTE_RANGE.exec(header.trim());
  // Multipart or unknown range units can be served as a complete 200 response.
  if (!match || (!match[1] && !match[2])) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size, Number(match[2]) + 1) : size;
  if (start >= end) return null;
  return { start, end, contentRange: `bytes ${start}-${end - 1}/${size}` };
}

/** Whether a Range header names one byte range, the only kind `singleByteRange` serves as a partial response. */
export function isSingleByteRange(header: string): boolean {
  const match = SINGLE_BYTE_RANGE.exec(header.trim());
  return Boolean(match && (match[1] || match[2]));
}
