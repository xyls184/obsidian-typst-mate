/**
 * Shared lexical scanning utilities for Typst code and math expressions.
 */

export type TypstOpaqueKind = 'string' | 'blockComment' | 'lineComment' | 'raw' | 'unicodeEscape';

export interface TypstOpaqueMatch {
  end: number;
  kind: TypstOpaqueKind;
}

export interface TypstOpaqueOptions {
  includeRaw?: boolean;
  includeUnicodeEscape?: boolean;
}

export interface TypstProtectedOptions extends TypstOpaqueOptions {
  includeEscape?: boolean;
  includeHashCall?: boolean;
}

export interface TypstOpaqueScan {
  stripped: string;
  hasString: boolean;
  hasComment: boolean;
  hasRaw: boolean;
}

/** Counts consecutive backslashes immediately before `index`. */
export function countPrecedingBackslashes(text: string, index: number): number {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) count++;
  return count;
}

/** Finds the index of the quote closing the double-quoted string at `openQuote`. */
export function findClosingQuote(text: string, openQuote: number): number {
  for (let i = openQuote + 1; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '"') return i;
  }
  return -1;
}

/**
 * Matches a Typst opaque span starting at `index` (strings, nested block comments,
 * line comments, optional inline raw spans, and optional `\u{...}` escapes).
 */
export function matchTypstOpaqueSpan(
  text: string,
  index: number,
  options: TypstOpaqueOptions = {},
): TypstOpaqueMatch | null {
  const { includeRaw = true, includeUnicodeEscape = true } = options;
  const ch = text[index];

  // Closed double-quoted string `"..."` (skipping escaped quotes/backslashes).
  if (ch === '"' && countPrecedingBackslashes(text, index) % 2 === 0) {
    const qEnd = findClosingQuote(text, index);
    if (qEnd !== -1) {
      return { end: qEnd + 1, kind: 'string' };
    }
  }

  // Nested Typst block comment `/* ... */`.
  if (ch === '/' && text[index + 1] === '*') {
    let depth = 1;
    let j = index + 2;
    while (j < text.length && depth > 0) {
      if (text[j] === '/' && text[j + 1] === '*') {
        depth++;
        j += 2;
      } else if (text[j] === '*' && text[j + 1] === '/') {
        depth--;
        j += 2;
      } else {
        j++;
      }
    }
    if (depth === 0) {
      return { end: j, kind: 'blockComment' };
    }
  }

  // Typst line comment `// ...`.
  if (ch === '/' && text[index + 1] === '/') {
    const nl = text.indexOf('\n', index + 2);
    const end = nl === -1 ? text.length : nl;
    return { end, kind: 'lineComment' };
  }

  // Closed inline raw span `` `...` ``.
  if (includeRaw && ch === '`') {
    let ticks = 1;
    while (text[index + ticks] === '`') ticks++;
    if (ticks === 2) {
      return { end: index + 2, kind: 'raw' };
    }
    const closing = '`'.repeat(ticks);
    const end = text.indexOf(closing, index + ticks);
    if (end !== -1) {
      let closeEnd = end + ticks;
      while (text[closeEnd] === '`') closeEnd++;
      return { end: closeEnd, kind: 'raw' };
    }
  }

  // Typst Unicode escape `\u{...}` (never a LaTeX macro or math word).
  if (
    includeUnicodeEscape &&
    ch === '\\' &&
    text[index + 1] === 'u' &&
    text[index + 2] === '{' &&
    countPrecedingBackslashes(text, index) % 2 === 0
  ) {
    let j = index + 3;
    while (j < text.length && /[0-9a-fA-F]/.test(text[j]!)) j++;
    if (j > index + 3 && text[j] === '}') {
      return { end: j + 1, kind: 'unicodeEscape' };
    }
  }

  return null;
}

/** Finds the index of the delimiter closing the one opened at `openIdx`. */
export function findClosingDelimiter(
  text: string,
  openIdx: number,
  openCh: string,
  closeCh: string,
  options: { skipOpaque?: boolean } = {},
): number {
  const { skipOpaque = true } = options;
  let depth = 0;

  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (skipOpaque && openCh !== '"') {
      const match = matchTypstOpaqueSpan(text, i, { includeRaw: false, includeUnicodeEscape: false });
      if (match) {
        i = match.end - 1;
        continue;
      }
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }

  return -1;
}

/**
 * Replaces Typst opaque spans (closed `"..."` strings, block comments,
 * `// ...` line comments, closed inline raw spans, and `\u{...}` escapes)
 * with spaces so their contents never trigger LaTeX or word-splitting heuristics.
 */
export function scanTypstOpaqueSpans(code: string): TypstOpaqueScan {
  let stripped = '';
  let hasString = false;
  let hasComment = false;
  let hasRaw = false;

  for (let i = 0; i < code.length; i++) {
    const match = matchTypstOpaqueSpan(code, i);
    if (match) {
      stripped += ' '.repeat(match.end - i);
      if (match.kind === 'string') hasString = true;
      else if (match.kind === 'blockComment' || match.kind === 'lineComment') hasComment = true;
      else if (match.kind === 'raw') hasRaw = true;
      i = match.end - 1;
      continue;
    }
    stripped += code[i]!;
  }

  return { stripped, hasString, hasComment, hasRaw };
}

/** Matches an unescaped Typst `#ident(...)` code call starting at `hashIndex`, returning its closing `)` index or `-1`. */
export function matchHashCallEnd(input: string, hashIndex: number): number {
  if (input[hashIndex] !== '#' || countPrecedingBackslashes(input, hashIndex) % 2 === 1) return -1;
  const tail = input.slice(hashIndex + 1);
  const identMatch = tail.match(/^[A-Za-z_][A-Za-z0-9_.-]*/);
  if (!identMatch) return -1;

  let cursor = hashIndex + 1 + identMatch[0].length;
  while (input[cursor] === ' ') cursor++;
  if (input[cursor] !== '(') return -1;

  return findClosingDelimiter(input, cursor, '(', ')');
}

/**
 * Matches a protected Typst span starting at `index` (opaque spans, optional
 * `\` escapes, and optional `#ident(...)` calls) and returns its exclusive end
 * index, or `-1` if none starts at `index`.
 */
export function matchTypstProtectedEnd(text: string, index: number, options: TypstProtectedOptions = {}): number {
  const { includeRaw = true, includeUnicodeEscape = true, includeEscape = true, includeHashCall = false } = options;

  const opaque = matchTypstOpaqueSpan(text, index, { includeRaw, includeUnicodeEscape });
  if (opaque) return opaque.end;

  if (includeEscape && text[index] === '\\') {
    return Math.min(index + 2, text.length);
  }

  if (includeHashCall && text[index] === '#') {
    const hashEnd = matchHashCallEnd(text, index);
    if (hashEnd !== -1) return hashEnd + 1;
  }

  return -1;
}
