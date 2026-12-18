import { describe, expect, it } from 'bun:test';
import { findRelaxedInlineMath } from '../../src/constants';
import { extractPreviewPackages } from '../../src/utils/previewPackages';

describe('findRelaxedInlineMath', () => {
  it('matches inline math ending with whitespace before closing dollar', () => {
    expect(findRelaxedInlineMath('Text $f(x) $ more')).toEqual([{ index: 5, length: 7, code: 'f(x)' }]);
    expect(findRelaxedInlineMath('$a + b $')).toEqual([{ index: 0, length: 8, code: 'a + b' }]);
  });

  it('skips escaped dollar signs while keeping double-escaped ones', () => {
    expect(findRelaxedInlineMath('Price \\$10 and $x $')).toEqual([{ index: 15, length: 4, code: 'x' }]);
    expect(findRelaxedInlineMath('Escaped \\$foo $ bar $')).toEqual([{ index: 14, length: 7, code: ' bar' }]);
    expect(findRelaxedInlineMath('\\\\$y $')).toEqual([{ index: 2, length: 4, code: 'y' }]);
  });

  it('matches before CJK punctuation and excludes display math $$', () => {
    expect(findRelaxedInlineMath('公式$a + b $，结束')).toEqual([{ index: 2, length: 8, code: 'a + b' }]);
    expect(findRelaxedInlineMath('$$a + b $$')).toEqual([]);
  });
});

describe('extractPreviewPackages', () => {
  it('returns empty array when no preview imports exist', () => {
    expect(extractPreviewPackages('#set text(size: 12pt)\n$x^2$')).toEqual([]);
  });

  it('extracts and deduplicates multiple preview packages', () => {
    const code = [
      '#import "@preview/mannot:0.3.1": *',
      '#import "@preview/quick-maths:0.2.1": shorthands',
      '#import "@preview/mannot:0.3.1": mark',
      '#import "@local/custom:0.1.0": foo',
    ].join('\n');

    expect(extractPreviewPackages(code)).toEqual([
      { namespace: 'preview', name: 'mannot', version: '0.3.1' },
      { namespace: 'preview', name: 'quick-maths', version: '0.2.1' },
    ]);
  });
});
