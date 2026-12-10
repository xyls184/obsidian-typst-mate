/**
 * Normalisation for LaTeX -> Typst math output.
 *
 * `tylax` renders upright text runs as function calls (`upright(A B C)`,
 * `#text[abc]`), emits `#box(...)[$ ... $]` for `\boxed{...}`, emits bare
 * `display`/`inline` keywords or `scriptstyle(...)`/`scriptscriptstyle(...)`
 * calls for style switches, splits every italic word into single letters
 * (`out` -> `o u t`), and splits multi-digit numbers and decimals (`30` ->
 * `3 0`, `3.14` -> `3 . 1 4`).
 *
 * This module rewrites the converter output to valid, idempotent Typst 0.15
 * math matching Obsidian / Typst conventions.
 */

import { annotateLatexStyleScopes, preprocessLatexMath } from './latexPreprocess';
import { countPrecedingBackslashes, findClosingDelimiter, matchTypstProtectedEnd } from './typstScanner';

export { preprocessLatexMath } from './latexPreprocess';

export interface NormalizeTypstMathOptions {
  /** Internal marker used to restore `{...}` brace boundaries for `\displaystyle`/`\textstyle`. */
  styleEndMarker?: string;
}

/**
 * Matches text the converter split into single characters (`A B C`, `T r`).
 * Contiguous words stay untouched so symbol names such as `upright(alpha)`
 * are not turned into literal text.
 */
const SPLIT_LETTER_RUN = /^[A-Za-z0-9](?: +[A-Za-z0-9])*$/;

/** Typst 0.15 symbol rewrites for deprecated or unsupported `tylax` outputs. */
const TYPST_SYMBOL_REWRITES: Readonly<Record<string, string>> = {
  'planck.reduce': 'planck',
  'tack.r.double': 'tack.rr',
  nleq: 'lt.eq.not',
  ngeq: 'gt.eq.not',
  nleqslant: 'lt.eq.not',
  ngeqslant: 'gt.eq.not',
  nsubseteq: 'subset.eq.not',
  nsupseteq: 'supset.eq.not',
  subsetneq: 'subset.neq',
  supsetneq: 'supset.neq',
  owns: 'in.rev',
  impliedby: 'arrow.l.double.long',
  dotsi: 'dots.c',
};

/** Non-function Typst symbols that `tylax` can glue directly to operands. */
const NON_FUNCTION_GLUED_SYMBOLS = new Set(['infinity', 'dots.h.c', 'bowtie']);

const LEGACY_STYLE_CALLS: ReadonlyArray<readonly [from: string, to: string]> = [
  ['scriptstyle', 'script'],
  ['scriptscriptstyle', 'sscript'],
];

const OPAQUE_TEXT_OR_COMMENT = {
  includeRaw: false,
  includeUnicodeEscape: false,
  includeEscape: true,
  includeHashCall: false,
} as const;

const PROTECTED_ALL = {
  includeRaw: true,
  includeUnicodeEscape: true,
  includeEscape: true,
  includeHashCall: true,
} as const;

function isWordBoundaryChar(ch: string | undefined): boolean {
  return ch === undefined || !/[A-Za-z0-9_.]/.test(ch);
}

/** Returns true if `input` contains any unescaped `$` outside Typst strings and comments. */
function hasUnescapedDollar(input: string): boolean {
  for (let i = 0; i < input.length; i++) {
    const protectedEnd = matchTypstProtectedEnd(input, i, OPAQUE_TEXT_OR_COMMENT);
    if (protectedEnd !== -1) {
      i = protectedEnd - 1;
      continue;
    }
    if (input[i] === '$') return true;
  }
  return false;
}

/**
 * Unwraps outer `#math.equation(...)[$ ... $]` or `$ ... $` emitted by `tylax`
 * for environments like `align*` and `gather` so Obsidian's `$$...$$` wrapper
 * does not break on inner `$` delimiters.
 */
function unwrapEquationWrapper(input: string): string {
  const originalTrimmed = input.trim();
  let current = originalTrimmed;

  const prefix = '#math.equation(';
  if (current.startsWith(prefix)) {
    const closeParen = findClosingDelimiter(current, prefix.length - 1, '(', ')');
    if (closeParen !== -1) {
      let cursor = closeParen + 1;
      while (current[cursor] === ' ') cursor++;
      if (current[cursor] === '[') {
        const closeBracket = findClosingDelimiter(current, cursor, '[', ']');
        if (closeBracket === current.length - 1) {
          current = current.slice(cursor + 1, closeBracket).trim();
        }
      }
    }
  }

  if (
    current.length >= 2 &&
    current.startsWith('$') &&
    !current.startsWith('$$') &&
    current.endsWith('$') &&
    !current.endsWith('$$') &&
    countPrecedingBackslashes(current, current.length - 1) % 2 === 0
  ) {
    const inner = current.slice(1, -1);
    if (!hasUnescapedDollar(inner)) {
      return inner.trim();
    }
  }

  return current === originalTrimmed ? input : current;
}

/**
 * Finds `name(` calls at identifier boundaries (outside strings/comments)
 * and rewrites them through `transform`. Returning `null` keeps the call.
 */
function replaceCall(input: string, name: string, transform: (inner: string) => string | null): string {
  let out = '';
  let copied = 0;

  for (let i = 0; i < input.length; i++) {
    const protectedEnd = matchTypstProtectedEnd(input, i, OPAQUE_TEXT_OR_COMMENT);
    if (protectedEnd !== -1) {
      i = protectedEnd - 1;
      continue;
    }

    if (!input.startsWith(name, i) || !isWordBoundaryChar(input[i - 1])) continue;

    let cursor = i + name.length;
    while (input[cursor] === ' ') cursor++;
    if (input[cursor] !== '(') continue;

    const close = findClosingDelimiter(input, cursor, '(', ')');
    if (close === -1) continue;

    const inner = input.slice(cursor + 1, close);
    const replacement = transform(inner);
    if (replacement === null) continue;

    out += input.slice(copied, i) + replacement;
    copied = close + 1;
    i = close;
  }

  return copied === 0 ? input : out + input.slice(copied);
}

function quote(content: string): string {
  return `"${content.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function isQuoted(content: string): boolean {
  if (content.length < 2 || !content.startsWith('"') || !content.endsWith('"')) return false;
  for (let i = 1; i < content.length - 1; i++) {
    if (content[i] === '\\') i++;
    else if (content[i] === '"') return false;
  }
  return true;
}

function isPlainRun(content: string): boolean {
  return SPLIT_LETTER_RUN.test(content);
}

/** `A B C` -> `ABC`; spaces only separate the split letters of one word. */
function joinRun(content: string): string {
  return content.replace(/ +/g, '');
}

/** Returns `inner` if the whole string is exactly `name(...)`, else null. */
function matchCall(input: string, name: string): string | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith(`${name}(`)) return null;
  const close = findClosingDelimiter(trimmed, name.length, '(', ')');
  if (close !== trimmed.length - 1) return null;
  return trimmed.slice(name.length + 1, close);
}

/** `#box(stroke: ..., ...)[$ inner $]` -> `boxed(inner)` to avoid inner `$` breaking math delimiters. */
function replaceBoxedMarkup(input: string): string {
  const token = '#box(';
  let out = '';
  let copied = 0;

  for (let i = 0; i < input.length; i++) {
    const protectedEnd = matchTypstProtectedEnd(input, i, OPAQUE_TEXT_OR_COMMENT);
    if (protectedEnd !== -1) {
      i = protectedEnd - 1;
      continue;
    }
    if (!input.startsWith(token, i)) continue;

    const closeParen = findClosingDelimiter(input, i + '#box'.length, '(', ')');
    if (closeParen === -1) continue;

    // Preserve `#box(fill: ...)[...]` generated by `\colorbox` / `\fcolorbox`.
    const args = input.slice(i + token.length, closeParen);
    if (/\bfill\s*:/.test(args)) continue;

    let cursor = closeParen + 1;
    while (input[cursor] === ' ') cursor++;
    if (input[cursor] !== '[') continue;

    const closeBracket = findClosingDelimiter(input, cursor, '[', ']');
    if (closeBracket === -1) continue;

    const body = input.slice(cursor + 1, closeBracket).trim();
    if (!body.startsWith('$') || !body.endsWith('$') || body.length < 2) continue;

    const inner = body.slice(1, -1).trim();
    out += `${input.slice(copied, i)}boxed(${replaceBoxedMarkup(inner)})`;
    copied = closeBracket + 1;
    i = closeBracket;
  }

  return copied === 0 ? input : out + input.slice(copied);
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function endsWithSlashDenominator(out: string): boolean {
  let j = out.length - 1;
  while (j >= 0 && isDigit(out[j])) j--;
  return j >= 0 && out[j] === '/';
}

/**
 * Rewrites deprecated Typst 0.14 symbol names emitted by `tylax` to Typst 0.15
 * equivalents and inserts a separating space when `tylax` glues non-function
 * symbols to digits, `(`, or unary `-`.
 */
function normalizeTypstSymbolsAndSpacing(input: string): string {
  let out = '';

  for (let i = 0; i < input.length; i++) {
    const protectedEnd = matchTypstProtectedEnd(input, i, PROTECTED_ALL);
    if (protectedEnd !== -1) {
      out += input.slice(i, protectedEnd);
      i = protectedEnd - 1;
      continue;
    }

    const ch = input[i]!;
    if (((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) && isWordBoundaryChar(input[i - 1])) {
      const match = input.slice(i).match(/^([A-Za-z]+(?:\.[A-Za-z]+)*)([0-9]*)/);
      if (match) {
        const basePath = match[1]!;
        const digits = match[2] ?? '';
        const end = i + basePath.length + digits.length;
        const next = input[end];

        if (next === undefined || !/[A-Za-z.]/.test(next)) {
          let rewritten = TYPST_SYMBOL_REWRITES[basePath];
          if (!rewritten && (basePath === 'sect' || basePath.startsWith('sect.'))) {
            rewritten = `inter${basePath.slice('sect'.length)}`;
          }

          if (rewritten || NON_FUNCTION_GLUED_SYMBOLS.has(basePath)) {
            const symbol = rewritten ?? basePath;
            out += symbol;
            if (digits.length > 0) {
              out += ` ${digits}`;
            } else if (next === '(') {
              out += ' ';
            } else if (next === '-' && input[end + 1] !== undefined && /[\s0-9]/.test(input[end + 1]!)) {
              out += ' ';
            }
            i = end - 1;
            continue;
          }
        }
      }
    }

    out += ch;
  }

  return out;
}

/** Rejoins multi-digit numbers and decimals split by `tylax` (`3 0` -> `30`, `3 . 1 4` -> `3.14`). */
function joinSplitNumbers(input: string): string {
  let out = '';

  for (let i = 0; i < input.length; i++) {
    const protectedEnd = matchTypstProtectedEnd(input, i, {
      includeRaw: true,
      includeUnicodeEscape: false,
      includeEscape: false,
      includeHashCall: true,
    });
    if (protectedEnd !== -1) {
      out += input.slice(i, protectedEnd);
      i = protectedEnd - 1;
      continue;
    }

    const ch = input[i]!;
    if (ch === ' ' && isDigit(out[out.length - 1]) && !endsWithSlashDenominator(out)) {
      if (isDigit(input[i + 1])) continue;
      if (input[i + 1] === '.' && input[i + 2] === ' ' && isDigit(input[i + 3])) {
        out += '.';
        i += 2;
        continue;
      }
    }

    out += ch;
  }

  return out;
}

/** `#text[abc]` -> `"abc"` (Typst markup text inside math). */
function replaceTextMarkup(input: string): string {
  const token = '#text[';
  let out = '';
  let copied = 0;

  for (let i = 0; i < input.length; i++) {
    const protectedEnd = matchTypstProtectedEnd(input, i, OPAQUE_TEXT_OR_COMMENT);
    if (protectedEnd !== -1) {
      i = protectedEnd - 1;
      continue;
    }
    if (!input.startsWith(token, i)) continue;

    const open = i + '#text'.length;
    const close = findClosingDelimiter(input, open, '[', ']');
    if (close === -1) continue;

    out += `${input.slice(copied, i)}${quote(input.slice(open + 1, close))}`;
    copied = close + 1;
    i = close;
  }

  return copied === 0 ? input : out + input.slice(copied);
}

/** `upright(...)` -> quoted upright text, keeping a `bold(...)` wrapper. */
function replaceUpright(input: string): string {
  return replaceCall(input, 'upright', (rawInner) => {
    const inner = rawInner.trim();

    // `upright("abc")` is already upright text.
    if (isQuoted(inner)) return inner;

    const boldInner = matchCall(inner, 'bold');
    if (boldInner !== null) {
      const content = boldInner.trim();
      if (isQuoted(content)) return `bold(${content})`;
      if (isPlainRun(content)) return `bold(${quote(joinRun(content))})`;
      return null;
    }

    if (isPlainRun(inner)) return quote(joinRun(inner));

    return null;
  });
}

function rewriteLegacyStyleCalls(input: string): string {
  let out = input;
  for (const [from, to] of LEGACY_STYLE_CALLS) {
    out = replaceCall(out, from, (inner) => {
      const normalized = rewriteLegacyStyleCalls(inner).trim();
      return normalized ? `${to}(${normalized})` : '';
    });
  }
  return out;
}

function matchBareStyleKeyword(input: string, index: number): 'display' | 'inline' | null {
  const keyword = input.startsWith('display', index) ? 'display' : input.startsWith('inline', index) ? 'inline' : null;
  if (!keyword) return null;

  const end = index + keyword.length;
  // In Typst math mode, `display(...)` requires `(` directly after the name;
  // `display (...)` with a space is still a bare identifier followed by parens.
  if (!isWordBoundaryChar(input[index - 1]) || !isWordBoundaryChar(input[end]) || input[end] === '(') {
    return null;
  }
  return keyword;
}

interface StyleScopeResult {
  text: string;
  nextIndex: number;
  consumedMarker: boolean;
}

function scanStyleScope(
  input: string,
  start: number,
  markerToken: string | null,
  stopAtScopeEnd: boolean,
): StyleScopeResult {
  let out = '';
  let depth = 0;

  for (let i = start; i < input.length; i++) {
    const ch = input[i]!;

    if (stopAtScopeEnd && depth === 0) {
      if (markerToken && input.startsWith(markerToken, i)) {
        return { text: out, nextIndex: i + markerToken.length, consumedMarker: true };
      }
      // Stop before delimiters/separators that would make `display(...)` invalid
      // (`unexpected argument`, `expected content, found array`) or cross cells/lines.
      if (ch === ')' || ch === ']' || ch === '}' || ch === ',' || ch === ';' || ch === '&') {
        return { text: out, nextIndex: i, consumedMarker: false };
      }
      if (ch === '\\' && (i + 1 === input.length || /\s/.test(input[i + 1]!))) {
        return { text: out, nextIndex: i, consumedMarker: false };
      }
    }

    const protectedEnd = matchTypstProtectedEnd(input, i, PROTECTED_ALL);
    if (protectedEnd !== -1) {
      out += input.slice(i, protectedEnd);
      i = protectedEnd - 1;
      continue;
    }

    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      out += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth > 0) depth--;
      out += ch;
      continue;
    }

    const bareKeyword = matchBareStyleKeyword(input, i);
    if (bareKeyword) {
      const inner = scanStyleScope(input, i + bareKeyword.length, markerToken, true);
      const body = inner.text.trim();
      if (!body) {
        if (out.endsWith(' ') && input[inner.nextIndex] === ' ') {
          out = out.slice(0, -1);
        }
      } else {
        const keepTrailingSpace =
          !inner.consumedMarker &&
          inner.nextIndex < input.length &&
          /[&\\]/.test(input[inner.nextIndex]!) &&
          /\s$/.test(inner.text);
        out += `${bareKeyword}(${body})${keepTrailingSpace ? ' ' : ''}`;
      }
      i = inner.nextIndex - 1;
      continue;
    }

    out += ch;
  }

  return { text: out, nextIndex: input.length, consumedMarker: false };
}

/**
 * Rewrites `scriptstyle(...)`/`scriptscriptstyle(...)` to `script(...)`/`sscript(...)`
 * and wraps bare `display`/`inline` style switches into `display(...)`/`inline(...)`.
 */
function normalizeStyleFunctions(input: string, styleEndMarker?: string): string {
  const withCalls = rewriteLegacyStyleCalls(input);
  const markerToken = styleEndMarker ? quote(styleEndMarker) : null;
  let out = scanStyleScope(withCalls, 0, markerToken, false).text;
  if (markerToken && out.includes(markerToken)) {
    out = out.replaceAll(` ${markerToken}`, '').replaceAll(`${markerToken} `, '').replaceAll(markerToken, '');
  }
  return out;
}

/**
 * Escapes `%` as `\%` in Typst math so Markdown parsers (e.g. Obsidian) do not
 * interpret `%` or `%%` as comments, while leaving quoted strings, Typst
 * comments, raw spans, and `#call(...)` code arguments (such as `20%`) untouched.
 */
function escapeMathPercent(input: string): string {
  if (!input.includes('%')) return input;

  let out = '';
  for (let i = 0; i < input.length; i++) {
    const protectedEnd = matchTypstProtectedEnd(input, i, {
      includeRaw: true,
      includeUnicodeEscape: false,
      includeEscape: true,
      includeHashCall: true,
    });
    if (protectedEnd !== -1) {
      out += input.slice(i, protectedEnd);
      i = protectedEnd - 1;
      continue;
    }

    const ch = input[i]!;
    if (ch === '%') {
      out += '\\%';
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Rewrites Typst math output so boxed formulas use `boxed(...)`, upright text
 * is quoted, style switches use function calls, deprecated/glued symbols are
 * fixed, and split numbers are rejoined while italic words stay spaced.
 */
export function normalizeTypstMath(input: string, options: NormalizeTypstMathOptions = {}): string {
  if (!input) return input;
  let out = unwrapEquationWrapper(input);
  out = replaceBoxedMarkup(out);
  out = replaceTextMarkup(out);
  out = replaceUpright(out);
  out = normalizeTypstSymbolsAndSpacing(out);
  out = joinSplitNumbers(out);
  out = normalizeStyleFunctions(out, options.styleEndMarker);
  out = escapeMathPercent(out);
  // `bold(#text[abc])` is handled because the text markup is already quoted.
  return out;
}

/**
 * Full LaTeX -> Typst math conversion pipeline combining LaTeX preprocessing,
 * brace-group style scope preservation, raw conversion, and Typst normalization.
 */
export function convertLatexMath(latex: string, rawConvert: (latex: string) => string): string {
  const preprocessed = preprocessLatexMath(latex);
  const hasScopedStyle = /\\(?:display|text)style(?![A-Za-z])/.test(preprocessed);

  let styleEndMarker: string | undefined;
  let conversionInput = preprocessed;
  if (hasScopedStyle) {
    styleEndMarker = 'TYPSTMATESTYLEEND';
    while (preprocessed.includes(styleEndMarker)) styleEndMarker += 'X';
    conversionInput = annotateLatexStyleScopes(preprocessed, styleEndMarker);
  }

  return normalizeTypstMath(rawConvert(conversionInput), { styleEndMarker });
}
