import { describe, expect, it } from 'bun:test';
import {
  countPrecedingBackslashes,
  findClosingDelimiter,
  findClosingQuote,
  matchHashCallEnd,
  matchTypstOpaqueSpan,
  matchTypstProtectedEnd,
  scanTypstOpaqueSpans,
} from '../../src/utils/typstScanner';

describe('typstScanner', () => {
  it('counts preceding backslashes', () => {
    expect(countPrecedingBackslashes('abc', 0)).toBe(0);
    expect(countPrecedingBackslashes('\\"', 1)).toBe(1);
    expect(countPrecedingBackslashes('\\\\"', 2)).toBe(2);
    expect(countPrecedingBackslashes('a\\\\\\"b', 4)).toBe(3);
  });

  it('finds closing quotes while skipping escaped quotes and backslashes', () => {
    expect(findClosingQuote('"hello"', 0)).toBe(6);
    expect(findClosingQuote('"a \\"b\\" c"', 0)).toBe(10);
    expect(findClosingQuote('"a \\\\"', 0)).toBe(5);
    expect(findClosingQuote('"unclosed', 0)).toBe(-1);
  });

  it('matches opaque spans including nested comments, line comments, raw spans, and unicode escapes', () => {
    expect(matchTypstOpaqueSpan('"abc"', 0)).toEqual({ end: 5, kind: 'string' });
    expect(matchTypstOpaqueSpan('/* outer /* inner */ outer */ x', 0)).toEqual({ end: 29, kind: 'blockComment' });
    expect(matchTypstOpaqueSpan('// line comment\nx', 0)).toEqual({ end: 15, kind: 'lineComment' });
    expect(matchTypstOpaqueSpan('``', 0)).toEqual({ end: 2, kind: 'raw' });
    expect(matchTypstOpaqueSpan('`raw code` x', 0)).toEqual({ end: 10, kind: 'raw' });
    expect(matchTypstOpaqueSpan('```raw ` tick``` x', 0)).toEqual({ end: 16, kind: 'raw' });
    expect(matchTypstOpaqueSpan('\\u{1F600} x', 0)).toEqual({ end: 9, kind: 'unicodeEscape' });
    expect(matchTypstOpaqueSpan('`raw`', 0, { includeRaw: false })).toBeNull();
    expect(matchTypstOpaqueSpan('\\u{41}', 0, { includeUnicodeEscape: false })).toBeNull();
  });

  it('finds closing delimiters while skipping opaque strings and comments', () => {
    const call = 'mark(x, label: "a)", note: /* ) */ 1)';
    expect(findClosingDelimiter(call, 4, '(', ')')).toBe(call.length - 1);

    const lineComment = 'func(1, // )\n2)';
    expect(findClosingDelimiter(lineComment, 4, '(', ')')).toBe(lineComment.length - 1);

    const rawBrace = '\\textbf{a{x}b}';
    expect(findClosingDelimiter(rawBrace, 7, '{', '}', { skipOpaque: false })).toBe(rawBrace.length - 1);
  });

  it('replaces opaque spans with equal-length spaces', () => {
    const input = 'a "str" /* /* c */ */ // line\n`raw` \\u{41} b';
    const scan = scanTypstOpaqueSpans(input);
    expect(scan.hasString).toBe(true);
    expect(scan.hasComment).toBe(true);
    expect(scan.hasRaw).toBe(true);
    expect(scan.stripped.length).toBe(input.length);
    expect(scan.stripped.startsWith('a ')).toBe(true);
    expect(scan.stripped.endsWith(' b')).toBe(true);
    expect(scan.stripped).not.toContain('str');
    expect(scan.stripped).not.toContain('line');
    expect(scan.stripped).not.toContain('raw');
  });

  it('matches unescaped #ident(...) calls and protected spans consistently', () => {
    expect(matchHashCallEnd('#box(fill: red)[x]', 0)).toBe(14);
    expect(matchHashCallEnd('#math.equation (x)', 0)).toBe(17);
    expect(matchHashCallEnd('\\#box(x)', 1)).toBe(-1);
    expect(matchHashCallEnd('\\\\#box(x)', 2)).toBe(8);
    expect(matchHashCallEnd('#box[x]', 0)).toBe(-1);

    expect(matchTypstProtectedEnd('a\\#box(x)', 2, { includeHashCall: true })).toBe(-1);
    expect(matchTypstProtectedEnd('#func(x) + 1', 0, { includeHashCall: true })).toBe(8);
    expect(matchTypstProtectedEnd('\\u{41}x', 0)).toBe(6);
  });
});
