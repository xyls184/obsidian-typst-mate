/**
 * LaTeX math preprocessing before `tylax` conversion.
 */

import { findClosingDelimiter } from './typstScanner';

interface CommandReplace {
  /** Command name without the leading backslash. */
  command: string;
  /** Whether the argument should still be preprocessed as LaTeX math. */
  preprocessArg?: boolean;
  /** Builds the replacement from the raw (or preprocessed) argument. */
  replace: (argument: string) => string;
}

const COMMAND_REPLACEMENTS: ReadonlyMap<string, CommandReplace> = new Map<string, CommandReplace>([
  // Bold upright text: keep the bold weight but typeset it as text, so the
  // result is `bold("abc")` instead of markup (`*a b c*`).
  ['textbf', { command: 'textbf', replace: (arg) => `\\boldsymbol{\\text{${arg}}}` }],
  ['textrm', { command: 'textrm', replace: (arg) => `\\text{${arg}}` }],
  ['textup', { command: 'textup', replace: (arg) => `\\text{${arg}}` }],
  ['textnormal', { command: 'textnormal', replace: (arg) => `\\text{${arg}}` }],
  // `\textsf{ABC}` converts to a bare word (`ABC`), which Typst rejects.
  ['textsf', { command: 'textsf', replace: (arg) => `\\mathsf{${arg}}` }],
  // Typst has no `mathnormal`; the argument is already math italic.
  ['mathnormal', { command: 'mathnormal', preprocessArg: true, replace: (arg) => arg }],
]);

/** Argument-free LaTeX commands normalized to Typst-friendly forms before conversion. */
const BARE_COMMAND_REPLACEMENTS: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
};

const FRACTION_COMMANDS = new Set(['frac', 'tfrac']);
const SCOPED_STYLE_COMMANDS = new Set(['displaystyle', 'textstyle']);

function isAsciiLetter(ch: string | undefined): boolean {
  return ch !== undefined && ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'));
}

/**
 * Reads one TeX command argument starting at `start` (skipping leading spaces)
 * and returns its exclusive end index, or `-1` if incomplete.
 */
function readLatexArgEnd(latex: string, start: number): number {
  let pos = start;
  while (pos < latex.length && latex[pos] === ' ') pos++;
  if (pos >= latex.length) return -1;

  const ch = latex[pos]!;
  if (ch === '{') {
    const close = findClosingDelimiter(latex, pos, '{', '}', { skipOpaque: false });
    return close === -1 ? -1 : close + 1;
  }

  if (ch === '\\') {
    if (pos + 1 >= latex.length) return -1;
    let end = pos + 1;
    if (isAsciiLetter(latex[end])) {
      while (end < latex.length && isAsciiLetter(latex[end])) end++;
      return end;
    }
    return pos + 2;
  }

  return pos + 1;
}

/**
 * Returns true if `latex[index]` starts a token that `tylax` would glue directly
 * onto a simplified slash denominator `a/b` (e.g. `1/nsum`, `A/sigmae`, `1/x(y)`).
 */
function needsSpaceAfterFraction(latex: string, index: number): boolean {
  if (index >= latex.length) return false;
  const ch = latex[index]!;
  if (/[A-Za-z0-9([{|]/.test(ch)) return true;
  // Backslash command (`\sum`, `\alpha`, `\,`, `\!`), excluding double-backslash `\\` line breaks.
  return ch === '\\' && latex[index + 1] !== '\\';
}

interface PreprocessSegmentResult {
  text: string;
  endedWithFrac: boolean;
}

function preprocessSegment(latex: string): PreprocessSegmentResult {
  let out = '';
  let endedWithFrac = false;

  for (let i = 0; i < latex.length; i++) {
    const ch = latex[i]!;

    if (ch === '{') {
      const close = findClosingDelimiter(latex, i, '{', '}', { skipOpaque: false });
      if (close !== -1) {
        const inner = preprocessSegment(latex.slice(i + 1, close));
        out += `{${inner.text}}`;
        endedWithFrac = inner.endedWithFrac;
        i = close;
        if (endedWithFrac && needsSpaceAfterFraction(latex, i + 1)) {
          out += ' ';
          endedWithFrac = false;
        }
        continue;
      }
    }

    if (ch !== '\\') {
      out += ch;
      endedWithFrac = false;
      continue;
    }

    // Escaped non-letter token (`\\`, `\{`, `\,`, etc.): consume both characters
    // so `\\textbf` is never mistaken for `\textbf`.
    if (!isAsciiLetter(latex[i + 1])) {
      const len = i + 1 < latex.length ? 2 : 1;
      out += latex.slice(i, i + len);
      i += len - 1;
      endedWithFrac = false;
      continue;
    }

    let end = i + 1;
    while (end < latex.length && isAsciiLetter(latex[end])) end++;
    const cmd = latex.slice(i + 1, end);

    // Preserve literal prose inside `\text{...}`.
    if (cmd === 'text' && latex[end] === '{') {
      const close = findClosingDelimiter(latex, end, '{', '}', { skipOpaque: false });
      if (close !== -1) {
        out += latex.slice(i, close + 1);
        i = close;
        endedWithFrac = false;
        continue;
      }
    }

    const cmdRule = COMMAND_REPLACEMENTS.get(cmd);
    if (cmdRule && latex[end] === '{') {
      const close = findClosingDelimiter(latex, end, '{', '}', { skipOpaque: false });
      if (close !== -1) {
        const rawArg = latex.slice(end + 1, close);
        const arg = cmdRule.preprocessArg ? preprocessSegment(rawArg).text : rawArg;
        out += cmdRule.replace(arg);
        i = close;
        endedWithFrac = false;
        continue;
      }
    }

    if (FRACTION_COMMANDS.has(cmd)) {
      const arg1End = readLatexArgEnd(latex, end);
      const arg2End = arg1End !== -1 ? readLatexArgEnd(latex, arg1End) : -1;
      if (arg1End !== -1 && arg2End !== -1) {
        const argsProcessed = preprocessSegment(latex.slice(end, arg2End)).text;
        out += `\\${cmd}${argsProcessed}`;
        i = arg2End - 1;
        endedWithFrac = true;
        if (needsSpaceAfterFraction(latex, i + 1)) {
          out += ' ';
          endedWithFrac = false;
        }
        continue;
      }
    }

    const bareReplacement = BARE_COMMAND_REPLACEMENTS[cmd];
    if (bareReplacement !== undefined) {
      out += bareReplacement;
      i = end - 1;
      endedWithFrac = false;
      continue;
    }

    out += latex.slice(i, end);
    i = end - 1;
    endedWithFrac = false;
  }

  return { text: out, endedWithFrac };
}

/**
 * Rewrites upright-text commands, `\lt`/`\gt`, and missing spacing after
 * `\frac`/`\tfrac` arguments before `tylax` conversion.
 */
export function preprocessLatexMath(latex: string): string {
  if (!latex || !latex.includes('\\')) return latex;
  return preprocessSegment(latex).text;
}

/**
 * Inserts internal `\text{<marker>}` tokens before closing `}` braces for any
 * `{...}` group containing `\displaystyle` or `\textstyle`, so group boundaries
 * survive `tylax` conversion and can be restored as `display(...)` / `inline(...)`.
 */
export function annotateLatexStyleScopes(latex: string, marker: string): string {
  if (!/\\(?:display|text)style(?![A-Za-z])/.test(latex)) return latex;

  let out = '';
  const braceCounts: number[] = [];

  for (let i = 0; i < latex.length; i++) {
    const ch = latex[i]!;

    if (ch === '{') {
      braceCounts.push(0);
      out += ch;
      continue;
    }

    if (ch === '}') {
      const count = braceCounts.pop() ?? 0;
      if (count > 0) {
        out += ` ${Array.from({ length: count }, () => `\\text{${marker}}`).join(' ')}`;
      }
      out += ch;
      continue;
    }

    if (ch !== '\\') {
      out += ch;
      continue;
    }

    if (!isAsciiLetter(latex[i + 1])) {
      const len = i + 1 < latex.length ? 2 : 1;
      out += latex.slice(i, i + len);
      i += len - 1;
      continue;
    }

    let end = i + 1;
    while (end < latex.length && isAsciiLetter(latex[end])) end++;
    const cmd = latex.slice(i + 1, end);

    if (cmd === 'text' && latex[end] === '{') {
      const close = findClosingDelimiter(latex, end, '{', '}', { skipOpaque: false });
      if (close !== -1) {
        out += latex.slice(i, close + 1);
        i = close;
        continue;
      }
    }

    if (SCOPED_STYLE_COMMANDS.has(cmd) && braceCounts.length > 0) {
      braceCounts[braceCounts.length - 1]!++;
    }

    out += latex.slice(i, end);
    i = end - 1;
  }

  return out;
}
