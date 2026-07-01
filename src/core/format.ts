/**
 * Format-string dissection: turn a format string into the literal fragments
 * that will appear verbatim in runtime log output.
 */

/**
 * Marks a spot where a non-literal token was concatenated into the format
 * string (e.g. `"%" PRIu64` or a macro). Fragments are split at these points.
 */
export const UNKNOWN_CHUNK = '\u0000';

// One printf conversion: %[flags][width][.precision][length]conversion
const PRINTF_SPEC =
  /%(?:%|[-+ #0']*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|j|z|t|L|q)?[diouxXeEfFgGaAcspn])/g;

// fmt/std::format: {{, }}, or a {...} replacement field (no nested braces)
const FMT_SPEC = /\{\{|\}\}|\{[^{}]*\}/g;

/**
 * Split a format string into literal fragments, dropping placeholders.
 * Returns fragments in order; empty and whitespace-only fragments are removed,
 * and fragments never span newlines or UNKNOWN_CHUNK boundaries.
 */
export function splitFragments(format: string, style: 'printf' | 'fmt' | 'raw'): string[] {
  let parts: string[];
  switch (style) {
    case 'printf':
      parts = splitBySpec(format, PRINTF_SPEC, (m) => (m === '%%' ? '%' : undefined));
      break;
    case 'fmt':
      parts = splitBySpec(format, FMT_SPEC, (m) => (m === '{{' ? '{' : m === '}}' ? '}' : undefined));
      break;
    case 'raw':
      parts = [format];
      break;
  }

  const fragments: string[] = [];
  for (const part of parts) {
    for (let piece of part.split(/[\r\n\u0000]+/)) {
      // A lone trailing '%' is usually half of a `"%" PRIu64`-style split literal.
      piece = piece.replace(/%$/, '');
      if (piece.trim().length > 0) {
        fragments.push(piece);
      }
    }
  }
  return fragments;
}

/**
 * Split `format` on matches of `spec`. Matches for which `literal` returns a
 * string are kept as literal text (escaped escapes like %% and {{); all other
 * matches are placeholder boundaries.
 */
function splitBySpec(
  format: string,
  spec: RegExp,
  literal: (match: string) => string | undefined
): string[] {
  const parts: string[] = [];
  let current = '';
  let last = 0;
  spec.lastIndex = 0;
  for (let m = spec.exec(format); m !== null; m = spec.exec(format)) {
    current += format.slice(last, m.index);
    last = m.index + m[0].length;
    const lit = literal(m[0]);
    if (lit !== undefined) {
      current += lit;
    } else {
      parts.push(current);
      current = '';
    }
  }
  current += format.slice(last);
  parts.push(current);
  return parts;
}

/** Resolve a C/C++ escape sequence (input includes the backslash). */
export function unescapeSequence(seq: string): string {
  const body = seq.slice(1);
  switch (body[0]) {
    case 'n': return '\n';
    case 't': return '\t';
    case 'r': return '\r';
    case '0': return body.length === 1 ? '\0' : parseNumeric(body, 8);
    case 'a': return '\x07';
    case 'b': return '\b';
    case 'f': return '\f';
    case 'v': return '\v';
    case '\\': return '\\';
    case "'": return "'";
    case '"': return '"';
    case '?': return '?';
    case 'x': return parseNumeric(body.slice(1), 16);
    case 'u': return parseNumeric(body.slice(1), 16);
    case 'U': return parseNumeric(body.slice(1), 16);
    default:
      return /^[0-7]+$/.test(body) ? parseNumeric(body, 8) : body;
  }
}

function parseNumeric(digits: string, radix: number): string {
  const code = parseInt(digits, radix);
  return Number.isNaN(code) ? '' : String.fromCodePoint(code);
}
