export function isCommentLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('#')
  );
}

/**
 * Compute starting character offset of each line in `content`.
 */
export function buildLineOffsets(lines: readonly string[]): number[] {
  const offsets: number[] = new Array(lines.length);
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    offsets[i] = pos;
    pos += lines[i].length + 1; // +1 for '\n'
  }
  return offsets;
}

/**
 * Advance `i` past a single/double/template string literal starting at `src[i]`.
 * Handles `${ ... }` interpolation inside template literals recursively.
 */
function skipStringLiteral(src: string, start: number): number {
  const quote = src[start];
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (quote === '`' && ch === '$' && src[i + 1] === '{') {
      i += 2;
      let braceDepth = 1;
      while (i < src.length && braceDepth > 0) {
        const c = src[i];
        const next = src[i + 1];
        if (c === '/' && next === '/') {
          i += 2;
          while (i < src.length && src[i] !== '\n') i++;
          continue;
        }
        if (c === '/' && next === '*') {
          i += 2;
          while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
          i += 2;
          continue;
        }
        if (c === '\'' || c === '"' || c === '`') {
          i = skipStringLiteral(src, i);
          continue;
        }
        if (c === '{') braceDepth++;
        else if (c === '}') braceDepth--;
        i++;
      }
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return i;
}

/**
 * Extract the balanced call argument text inside `(...)` starting at `openParenIdx`,
 * skipping JS/TS comments and string/template literals.
 */
export function extractBalancedParenContent(content: string, openParenIdx: number): string | null {
  if (content[openParenIdx] !== '(') return null;
  let depth = 0;
  let i = openParenIdx;
  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < content.length && content[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < content.length && !(content[i] === '*' && content[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      i = skipStringLiteral(content, i);
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return content.slice(openParenIdx + 1, i);
    }
    i++;
  }
  return null;
}

/**
 * Strip JS/TS single-line and block comments while preserving string literals.
 */
export function stripJsComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const end = skipStringLiteral(source, i);
      out += source.slice(i, end);
      i = end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Split a balanced argument list by top-level commas (outside nested parens/braces/brackets/strings).
 */
export function splitTopLevelArgs(argList: string): string[] {
  const args: string[] = [];
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let start = 0;
  let i = 0;
  while (i < argList.length) {
    const ch = argList[i];
    const next = argList[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < argList.length && argList[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < argList.length && !(argList[i] === '*' && argList[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      i = skipStringLiteral(argList, i);
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === ',' && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      args.push(argList.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  const tail = argList.slice(start);
  if (tail.trim().length > 0) args.push(tail);
  return args;
}
