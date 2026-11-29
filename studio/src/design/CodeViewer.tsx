import { useMemo } from 'react';
import './codeViewer.css';

export type CodeViewerLanguage = 'auto' | 'sql' | 'json' | 'js' | 'ts' | 'html' | 'css' | 'toml' | 'md';

type TokenKind = 'plain' | 'tag' | 'attr' | 'string' | 'comment' | 'keyword' | 'type' | 'number';
type Token = { kind: TokenKind; text: string };

const AUTO_TOKEN_RE = /<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|\/\/[^\n]*|<!doctype\b[^>]*>|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|<\/?[a-zA-Z][\w:-]*|\/>|>|\b[a-zA-Z_:][\w:-]*(?==)|\b(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|default|class|extends|implements|interface|type|enum|readonly|new|this|super|import|export|from|as|async|await|try|catch|finally|throw|typeof|instanceof|in|of|void|true|false|null|undefined|@media|@keyframes|@page|@container|@import)\b|\b(?:string|number|boolean|unknown|never|Record|Promise)\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)?\b/gi;

const SQL_TOKEN_RE = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\b(?:create|table|if|not|exists|primary|key|references|on|delete|cascade|alter|enable|row|level|security|drop|policy|for|all|select|insert|update|using|with|check|default|null|generated|always|as|identity|index|unique|constraint|where|from|and|or|in|order|by|desc|asc|limit|returns|begin|end|set)\b|\b(?:uuid|text|integer|int4|int8|bigint|boolean|bool|jsonb|json|timestamptz|timestamp|numeric|real|serial)\b|\b(?:auth\.uid|now|gen_random_uuid|coalesce|count|max|min)\b|\b\d+(?:\.\d+)?\b/gi;
const SQL_KEYWORD_RE = /^(?:create|table|if|not|exists|primary|key|references|on|delete|cascade|alter|enable|row|level|security|drop|policy|for|all|select|insert|update|using|with|check|default|null|generated|always|as|identity|index|unique|constraint|where|from|and|or|in|order|by|desc|asc|limit|returns|begin|end|set)$/i;
const SQL_TYPE_RE = /^(?:uuid|text|integer|int4|int8|bigint|boolean|bool|jsonb|json|timestamptz|timestamp|numeric|real|serial)$/i;
const SQL_BUILTIN_RE = /^(?:auth\.uid|now|gen_random_uuid|coalesce|count|max|min)$/i;

const JSON_TOKEN_RE = /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;

const TOML_TOKEN_RE = /#[^\n]*|^\s*\[[^\]]+\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b[a-zA-Z_][\w-]*(?=\s*=)|\b(?:true|false)\b|\b\d+(?:\.\d+)?\b/g;

function resolveLanguage(language: CodeViewerLanguage, filePath: string | undefined, content: string): CodeViewerLanguage {
  if (language !== 'auto') return language;
  const ext = filePath?.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'sql') return 'sql';
  if (ext === 'json') return 'json';
  if (ext === 'toml') return 'toml';
  if (ext === 'ts' || ext === 'tsx') return 'ts';
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs' || ext === 'jsx') return 'js';
  if (ext === 'html' || ext === 'htm' || ext === 'xml' || ext === 'svg') return 'html';
  if (ext === 'css' || ext === 'scss' || ext === 'less') return 'css';
  if (ext === 'md' || ext === 'markdown') return 'md';
  const trimmed = content.trimStart();
  if (/^(?:--\s|create\s+table\b|alter\s+table\b)/i.test(trimmed)) return 'sql';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(content);
      return 'json';
    } catch {
      // Fall through to auto tokenization when not strict JSON.
    }
  }
  return 'auto';
}

function tokenizeLine(line: string, lang: CodeViewerLanguage): Token[] {
  const out: Token[] = [];
  let last = 0;

  if (lang === 'sql') {
    SQL_TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SQL_TOKEN_RE.exec(line)) !== null) {
      if (m.index > last) out.push({ kind: 'plain', text: line.slice(last, m.index) });
      const text = m[0];
      let kind: TokenKind = 'plain';
      if (text.startsWith('--') || text.startsWith('/*')) kind = 'comment';
      else if (text.startsWith("'")) kind = 'string';
      else if (text.startsWith('"')) kind = 'attr';
      else if (SQL_TYPE_RE.test(text)) kind = 'type';
      else if (SQL_BUILTIN_RE.test(text)) kind = 'tag';
      else if (SQL_KEYWORD_RE.test(text)) kind = 'keyword';
      else if (/^\d/.test(text)) kind = 'number';
      out.push({ kind, text });
      last = m.index + text.length;
    }
  } else if (lang === 'json') {
    JSON_TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = JSON_TOKEN_RE.exec(line)) !== null) {
      if (m.index > last) out.push({ kind: 'plain', text: line.slice(last, m.index) });
      const text = m[0];
      const after = line.slice(m.index + text.length);
      let kind: TokenKind = 'plain';
      if (text.startsWith('"')) kind = /^\s*:/.test(after) ? 'attr' : 'string';
      else if (text === 'true' || text === 'false' || text === 'null') kind = 'keyword';
      else kind = 'number';
      out.push({ kind, text });
      last = m.index + text.length;
    }
  } else if (lang === 'toml') {
    TOML_TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TOML_TOKEN_RE.exec(line)) !== null) {
      if (m.index > last) out.push({ kind: 'plain', text: line.slice(last, m.index) });
      const text = m[0];
      let kind: TokenKind = 'plain';
      if (text.startsWith('#')) kind = 'comment';
      else if (text.trimStart().startsWith('[')) kind = 'tag';
      else if (text.startsWith('"') || text.startsWith("'")) kind = 'string';
      else if (text === 'true' || text === 'false') kind = 'keyword';
      else if (/^\d/.test(text)) kind = 'number';
      else kind = 'attr';
      out.push({ kind, text });
      last = m.index + text.length;
    }
  } else {
    AUTO_TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = AUTO_TOKEN_RE.exec(line)) !== null) {
      if (m.index > last) out.push({ kind: 'plain', text: line.slice(last, m.index) });
      const text = m[0];
      const nextChar = line[m.index + text.length];
      let kind: TokenKind = 'plain';
      if (text.startsWith('<!--') || text.startsWith('/*') || text.startsWith('//')) kind = 'comment';
      else if (/^<!doctype/i.test(text)) kind = 'comment';
      else if (text.startsWith('"') || text.startsWith("'") || text.startsWith('`')) kind = 'string';
      else if (text.startsWith('<') || text === '>' || text === '/>') kind = 'tag';
      else if (nextChar === '=' && /^[a-zA-Z_:]/.test(text)) kind = 'attr';
      else if (/^\d/.test(text)) kind = 'number';
      else if (/^(?:string|number|boolean|unknown|never|Record|Promise)$/.test(text)) kind = 'type';
      else kind = 'keyword';
      out.push({ kind, text });
      last = m.index + text.length;
    }
  }

  if (last < line.length) out.push({ kind: 'plain', text: line.slice(last) });
  return out.length ? out : [{ kind: 'plain', text: '' }];
}

/**
 * Lightweight, theme-token syntax-highlighted code viewer with line numbers.
 * Supports HTML, CSS, JS/TS, SQL, JSON, and TOML, capping highlighted lines at 4,000.
 */
export function CodeViewer({
  content,
  language = 'auto',
  filePath,
  compact = false,
  maxHeight,
}: {
  content: string;
  language?: CodeViewerLanguage;
  filePath?: string;
  compact?: boolean;
  maxHeight?: number | string;
}) {
  const effectiveLang = useMemo(
    () => resolveLanguage(language, filePath, content),
    [language, filePath, content],
  );

  const lines = useMemo(() => {
    const raw = content.split('\n');
    const highlight = raw.length <= 4000;
    return raw.map((line, i) => ({
      num: i + 1,
      tokens: highlight ? tokenizeLine(line, effectiveLang) : [{ kind: 'plain' as const, text: line }],
    }));
  }, [content, effectiveLang]);

  return (
    <pre
      className="om-design-code-pre"
      data-lang={effectiveLang}
      data-compact={compact || undefined}
      style={maxHeight !== undefined ? { maxHeight } : undefined}
    >
      <code>
        {lines.map(line => (
          <div key={line.num} className="om-design-code-line">
            <span className="om-design-code-ln" aria-hidden="true">{line.num}</span>
            <span className="om-design-code-text">
              {line.tokens.map((tok, i) =>
                tok.kind === 'plain' ? tok.text : <span key={i} className={`om-design-tok-${tok.kind}`}>{tok.text}</span>,
              )}
            </span>
          </div>
        ))}
      </code>
    </pre>
  );
}
