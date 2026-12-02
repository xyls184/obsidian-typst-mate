/**
 * Normalisation for LaTeX → Typst math output.
 *
 * `tylax` renders upright text runs as function calls (`upright(A B C)`,
 * `#text[abc]`), emits `#box(...)[$ ... $]` for `\boxed{...}`, splits
 * every italic word into single letters (`out` → `o u t`), and splits
 * multi-digit numbers and decimals (`30` → `3 0`, `3.14` → `3 . 1 4`).
 * Inside a Typst math expression a bare multi-letter run is an identifier
 * and fails with "unknown variable", and literal `$ ... $` inside `#box`
 * breaks Obsidian's `$...$` delimiter parser.
 *
 * This module rewrites the converter output to match Obsidian / Typst conventions:
 *
 *   #box(...)[$ ... $]        → boxed(...)
 *   upright(A B C)            → "ABC"
 *   upright(bold(T r))        → bold("Tr")
 *   #text[abc def]            → "abc def"
 *   bold(#text[abc])          → bold("abc")
 *   3 0 / 3 . 1 4             → 30 / 3.14
 *   deprecated/glued symbols  → Typst 0.15 symbols & spaced operands
 *
 * Only the shapes produced by the converter are touched; anything else is
 * left untouched.
 */

import { countPrecedingBackslashes, findClosingDelimiter, matchTypstOpaqueSpan } from './typstScanner';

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

/** Matches a Typst `#ident(...)` code call starting at `hashIndex`, returning its closing `)` index or `-1`. */
function matchHashCallEnd(input: string, hashIndex: number): number {
  if (input[hashIndex] !== '#') return -1;
  const tail = input.slice(hashIndex + 1);
  const identMatch = tail.match(/^[A-Za-z_][A-Za-z0-9_.-]*/);
  if (!identMatch) return -1;

  let cursor = hashIndex + 1 + identMatch[0].length;
  while (input[cursor] === ' ') cursor++;
  if (input[cursor] !== '(') return -1;

  return findClosingDelimiter(input, cursor, '(', ')');
}

/** Returns true if `input` contains any unescaped `$` outside Typst strings and comments. */
function hasUnescapedDollar(input: string): boolean {
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    const opaque = matchTypstOpaqueSpan(input, i, { includeRaw: false, includeUnicodeEscape: false });
    if (opaque) {
      i = opaque.end - 1;
      continue;
    }
    if (ch === '$') return true;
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
    const ch = input[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    const opaque = matchTypstOpaqueSpan(input, i, { includeRaw: false, includeUnicodeEscape: false });
    if (opaque) {
      i = opaque.end - 1;
      continue;
    }

    if (!input.startsWith(name, i)) continue;
    const prev = input[i - 1];
    if (prev !== undefined && /[A-Za-z0-9_.]/.test(prev)) continue;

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

/** `A B C` → `ABC`; spaces only separate the split letters of one word. */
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

/** `#box(stroke: ..., ...)[$ inner $]` → `boxed(inner)` to avoid inner `$` breaking math delimiters. */
function replaceBoxedMarkup(input: string): string {
  const token = '#box(';
  let out = '';
  let copied = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    const opaque = matchTypstOpaqueSpan(input, i, { includeRaw: false, includeUnicodeEscape: false });
    if (opaque) {
      i = opaque.end - 1;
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
    const ch = input[i]!;

    if (ch === '\\') {
      if (i + 1 < input.length) {
        out += ch + input[i + 1]!;
        i++;
      } else {
        out += ch;
      }
      continue;
    }

    const opaque = matchTypstOpaqueSpan(input, i);
    if (opaque) {
      out += input.slice(i, opaque.end);
      i = opaque.end - 1;
      continue;
    }

    const hashCallEnd = matchHashCallEnd(input, i);
    if (hashCallEnd !== -1) {
      out += input.slice(i, hashCallEnd + 1);
      i = hashCallEnd;
      continue;
    }

    const prev = input[i - 1];
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
      if (prev === undefined || !/[A-Za-z0-9_.]/.test(prev)) {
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
    }

    out += ch;
  }

  return out;
}

/** Rejoins multi-digit numbers and decimals split by `tylax` (`3 0` → `30`, `3 . 1 4` → `3.14`). */
function joinSplitNumbers(input: string): string {
  let out = '';

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    const opaque = matchTypstOpaqueSpan(input, i, { includeRaw: false, includeUnicodeEscape: false });
    if (opaque) {
      out += input.slice(i, opaque.end);
      i = opaque.end - 1;
      continue;
    }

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

/** `#text[abc]` → `"abc"` (Typst markup text inside math). */
function replaceTextMarkup(input: string): string {
  const token = '#text[';
  let out = '';
  let copied = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    const opaque = matchTypstOpaqueSpan(input, i, { includeRaw: false, includeUnicodeEscape: false });
    if (opaque) {
      i = opaque.end - 1;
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

/** `upright(...)` → quoted upright text, keeping a `bold(...)` wrapper. */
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
      return `upright(${rawInner})`;
    }

    if (isPlainRun(inner)) return quote(joinRun(inner));

    return null;
  });
}

/**
 * Escapes `%` as `\%` in Typst math so Markdown parsers (e.g. Obsidian) do not
 * interpret `%` or `%%` as comments, while leaving quoted strings, Typst
 * comments, and `#call(...)` code arguments (such as `20%`) untouched.
 */
function escapeMathPercent(input: string): string {
  if (!input.includes('%')) return input;

  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (ch === '\\') {
      if (i + 1 < input.length) {
        out += ch + input[i + 1]!;
        i++;
      } else {
        out += ch;
      }
      continue;
    }

    const opaque = matchTypstOpaqueSpan(input, i, { includeRaw: false, includeUnicodeEscape: false });
    if (opaque) {
      out += input.slice(i, opaque.end);
      i = opaque.end - 1;
      continue;
    }

    const hashCallEnd = matchHashCallEnd(input, i);
    if (hashCallEnd !== -1) {
      out += input.slice(i, hashCallEnd + 1);
      i = hashCallEnd;
      continue;
    }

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
 * is quoted, deprecated/glued symbols are fixed, and split numbers are rejoined
 * while italic words stay spaced.
 */
export function normalizeTypstMath(input: string): string {
  if (!input) return input;
  let out = unwrapEquationWrapper(input);
  out = replaceBoxedMarkup(out);
  out = replaceTextMarkup(out);
  out = replaceUpright(out);
  out = normalizeTypstSymbolsAndSpacing(out);
  out = joinSplitNumbers(out);
  out = escapeMathPercent(out);
  // `bold(#text[abc])` is handled because the text markup is already quoted.
  return out;
}

interface CommandReplace {
  /** Command name without the leading backslash. */
  command: string;
  /** Builds the replacement from the raw argument. */
  replace: (argument: string) => string;
}

const COMMAND_REPLACEMENTS: CommandReplace[] = [
  // Bold upright text: keep the bold weight but typeset it as text, so the
  // result is `bold("abc")` instead of markup (`*a b c*`).
  { command: 'textbf', replace: (arg) => `\\boldsymbol{\\text{${arg}}}` },
  { command: 'textrm', replace: (arg) => `\\text{${arg}}` },
  { command: 'textup', replace: (arg) => `\\text{${arg}}` },
  { command: 'textnormal', replace: (arg) => `\\text{${arg}}` },
  // `\textsf{ABC}` converts to a bare word (`ABC`), which Typst rejects.
  { command: 'textsf', replace: (arg) => `\\mathsf{${arg}}` },
  // Typst has no `mathnormal`; the argument is already math italic.
  { command: 'mathnormal', replace: (arg) => arg },
];

/** Argument-free LaTeX commands normalized to Typst-friendly forms before conversion. */
const BARE_COMMAND_REPLACEMENTS: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
};

/** Rewrites LaTeX upright-text and relation commands before conversion. */
export function preprocessLatexMath(latex: string): string {
  if (!latex.includes('\\')) return latex;

  let out = latex;
  for (const { command, replace } of COMMAND_REPLACEMENTS) {
    const token = `\\${command}{`;
    let from = 0;

    while (true) {
      const idx = out.indexOf(token, from);
      if (idx === -1) break;

      // Skip an escaped command such as `\\textbf`.
      if (countPrecedingBackslashes(out, idx) % 2 === 1) {
        from = idx + token.length;
        continue;
      }

      const close = findClosingDelimiter(out, idx + token.length - 1, '{', '}', { skipOpaque: false });
      if (close === -1) break;

      out = out.slice(0, idx) + replace(out.slice(idx + token.length, close)) + out.slice(close + 1);
      from = idx + 1;
    }
  }

  let rewritten = '';
  let copied = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== '\\' || countPrecedingBackslashes(out, i) % 2 === 1) continue;

    // Preserve literal prose inside `\text{...}`.
    if (out.startsWith('\\text{', i)) {
      const close = findClosingDelimiter(out, i + '\\text'.length, '{', '}', { skipOpaque: false });
      if (close !== -1) {
        i = close;
        continue;
      }
    }

    let end = i + 1;
    while (end < out.length && /[A-Za-z]/.test(out[end]!)) end++;
    if (end === i + 1) continue;

    const cmd = out.slice(i + 1, end);
    const replacement = BARE_COMMAND_REPLACEMENTS[cmd];
    if (replacement === undefined) {
      i = end - 1;
      continue;
    }

    rewritten += out.slice(copied, i) + replacement;
    copied = end;
    i = end - 1;
  }

  return copied === 0 ? out : rewritten + out.slice(copied);
}
