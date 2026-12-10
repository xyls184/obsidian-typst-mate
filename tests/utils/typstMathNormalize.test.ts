import { describe, expect, it } from 'bun:test';
import { normalizeTypstMath, preprocessLatexMath } from '../../src/utils/typstMathNormalize';

describe('normalizeTypstMath', () => {
  it('quotes upright text runs', () => {
    expect(normalizeTypstMath('upright(A B C)')).toBe('"ABC"');
    expect(normalizeTypstMath('x_(upright(m a x))')).toBe('x_("max")');
    expect(normalizeTypstMath('upright(kg) dot upright(m)')).toBe('upright(kg) dot "m"');
  });

  it('keeps the bold weight and quotes its content', () => {
    expect(normalizeTypstMath('upright(bold(T r))')).toBe('bold("Tr")');
    expect(normalizeTypstMath('hat(upright(bold(y)))')).toBe('hat(bold("y"))');
    expect(normalizeTypstMath('upright(bold(alpha))')).toBe('upright(bold(alpha))');
  });

  it('converts Typst text markup to strings', () => {
    expect(normalizeTypstMath('#text[abc def]')).toBe('"abc def"');
    expect(normalizeTypstMath('V_(#text[out])')).toBe('V_("out")');
    expect(normalizeTypstMath('bold(#text[abc])')).toBe('bold("abc")');
    expect(normalizeTypstMath('cases(x & x > 0, 0 & #text[otherwise])')).toBe('cases(x & x > 0, 0 & "otherwise")');
  });

  it('escapes special characters inside quoted text', () => {
    expect(normalizeTypstMath('#text[a"b]')).toBe('"a\\"b"');
  });

  it('leaves other math untouched', () => {
    expect(normalizeTypstMath('C_(o u t) plus.o S u b')).toBe('C_(o u t) plus.o S u b');
    expect(normalizeTypstMath('upright(alpha)')).toBe('upright(alpha)');
    expect(normalizeTypstMath('upright(a + b)')).toBe('upright(a + b)');
    expect(normalizeTypstMath('cal(O)')).toBe('cal(O)');
  });

  it('keeps the circled operator names produced by the converter', () => {
    expect(normalizeTypstMath('plus.o')).toBe('plus.o');
    expect(normalizeTypstMath('plus.o.big')).toBe('plus.o.big');
    expect(normalizeTypstMath('minus.o')).toBe('minus.o');
  });

  it('converts #box(...)[$ ... $] markup into boxed(...) and normalizes inner math', () => {
    expect(normalizeTypstMath('#box(stroke: 0.5pt, inset: 2pt, baseline: 20%)[$ i^(2)+ 1 $]')).toBe('boxed(i^(2)+ 1)');
    expect(
      normalizeTypstMath(
        '#box(stroke: 0.5pt, inset: 2pt, baseline: 20%)[$ upright(a d d r) (a_(i,j))= i^(2)+ i + j $]',
      ),
    ).toBe('boxed("addr" (a_(i,j))= i^(2)+ i + j)');
    expect(
      normalizeTypstMath(
        '#box(stroke: 0.5pt, inset: 2pt, baseline: 20%)[$ x + #box(stroke: 0.5pt, inset: 2pt, baseline: 20%)[$ 1 0 $] $]',
      ),
    ).toBe('boxed(x + boxed(10))');
  });

  it('preserves colorbox fill boxes while still normalizing inner numbers', () => {
    expect(normalizeTypstMath('#box(fill: yellow, inset: 2pt)[a + b]')).toBe('#box(fill: yellow, inset: 2pt)[a + b]');
    expect(normalizeTypstMath('#box(fill: yellow, stroke: red, inset: 2pt)[1 0 + 2 0]')).toBe(
      '#box(fill: yellow, stroke: red, inset: 2pt)[10 + 20]',
    );
  });

  it('rejoins multi-digit numbers and decimals split by tylax', () => {
    expect(normalizeTypstMath('5^(2)+ 5 + 0 = 3 0 .')).toBe('5^(2)+ 5 + 0 = 30 .');
    expect(normalizeTypstMath('1 0 0 + 2 0 0 = 3 0 0')).toBe('100 + 200 = 300');
    expect(normalizeTypstMath('1 0^(- 5) + 3 . 1 4 times 1 0^(2 3)')).toBe('10^(- 5) + 3.14 times 10^(23)');
    expect(normalizeTypstMath('frac(1 0, 2 0) = 0 . 5')).toBe('frac(10, 20) = 0.5');
    expect(normalizeTypstMath('1,0 0 0 + 2,5 0 0 = 3,5 0 0')).toBe('1,000 + 2,500 = 3,500');
    expect(normalizeTypstMath('a_(1 0,2 0) + mat(1 0, 2 0; 3 0, 4 0)')).toBe('a_(10,20) + mat(10, 20; 30, 40)');
  });

  it('does not join numbers across slash fractions, strings, comments, or closing parens', () => {
    expect(normalizeTypstMath('1/2 3')).toBe('1/2 3');
    expect(normalizeTypstMath('1/2 + 3 0')).toBe('1/2 + 30');
    expect(normalizeTypstMath('"第 1 0 行" + 2 0')).toBe('"第 1 0 行" + 20');
    expect(normalizeTypstMath('/* 1 0 . 5 */ 2 0')).toBe('/* 1 0 . 5 */ 20');
    expect(normalizeTypstMath('x_(1)0')).toBe('x_(1)0');
  });

  it('unwraps #math.equation(...)[$ ... $] and outer $ ... $ wrappers without touching inner $', () => {
    expect(normalizeTypstMath('#math.equation(block: true, numbering: none)[\n$ a & = 1 0 \\ b & = 2 0 $\n]')).toBe(
      'a & = 10 \\ b & = 20',
    );
    expect(normalizeTypstMath('$ x = 1 0 \\ y = 2 0 $')).toBe('x = 10 \\ y = 20');
    expect(normalizeTypstMath('$ a $ + $ b $')).toBe('$ a $ + $ b $');
  });

  it('handles quoted closing brackets inside #text[...] and upright(...)', () => {
    expect(normalizeTypstMath('#text[a]b]')).toBe('"a"b]');
    expect(normalizeTypstMath('#text[a"]"b]')).toBe('"a\\"]\\"b"');
    expect(normalizeTypstMath('upright("a)b")')).toBe('"a)b"');
  });

  it('escapes unescaped % in math while preserving strings, comments, existing \\%, and #call(...) ratios', () => {
    expect(normalizeTypstMath('1 0 0 %')).toBe('100 \\%');
    expect(normalizeTypstMath('5 0 % + 2 5 %')).toBe('50 \\% + 25 \\%');
    expect(normalizeTypstMath('5 0 %%')).toBe('50 \\%\\%');
    expect(normalizeTypstMath('frac(5 0 %, 1 0 0 %)')).toBe('frac(50 \\%, 100 \\%)');
    expect(normalizeTypstMath('100 \\%')).toBe('100 \\%');
    expect(normalizeTypstMath('"50%" + /* 50% */ 10 // 50%')).toBe('"50%" + /* 50% */ 10 // 50%');
    expect(normalizeTypstMath('#box(fill: yellow, baseline: 20%)[5 0 %]')).toBe(
      '#box(fill: yellow, baseline: 20%)[50 \\%]',
    );
    expect(normalizeTypstMath('#box(stroke: 0.5pt, inset: 2pt, baseline: 20%)[$ 5 0 % $]')).toBe('boxed(50 \\%)');
  });

  it('inserts spaces after glued non-function symbols before digits, parens, or minus', () => {
    expect(normalizeTypstMath('a infinity0 + infinity1 0')).toBe('a infinity 0 + infinity 10');
    expect(normalizeTypstMath('infinity(x) + infinity- 1')).toBe('infinity (x) + infinity - 1');
    expect(normalizeTypstMath('a dots.h.c0 + dots.h.c(x)')).toBe('a dots.h.c 0 + dots.h.c (x)');
    expect(normalizeTypstMath('a bowtie0 + bowtie(x)')).toBe('a bowtie 0 + bowtie (x)');
    expect(normalizeTypstMath('x0 + a1 + sin(x)')).toBe('x0 + a1 + sin(x)');
  });

  it('rewrites deprecated or incompatible tylax symbols to Typst 0.15 equivalents', () => {
    expect(normalizeTypstMath('A sect B + A sect.sq B + sect.big_(i=1) A_i')).toBe(
      'A inter B + A inter.sq B + inter.big_(i=1) A_i',
    );
    expect(normalizeTypstMath('planck.reduce / 2 + tack.r.double P')).toBe('planck / 2 + tack.rr P');
    expect(normalizeTypstMath('a nleq0 + b ngeq(x) + c nleqslant- 1 + d ngeqslant 0')).toBe(
      'a lt.eq.not 0 + b gt.eq.not (x) + c lt.eq.not - 1 + d gt.eq.not 0',
    );
    expect(normalizeTypstMath('A nsubseteq0 B + C nsupseteq 0 + D subsetneq 0 + E supsetneq 0')).toBe(
      'A subset.eq.not 0 B + C supset.eq.not 0 + D subset.neq 0 + E supset.neq 0',
    );
    expect(normalizeTypstMath('a owns0 + b impliedby0 + c dotsi0')).toBe(
      'a in.rev 0 + b arrow.l.double.long 0 + c dots.c 0',
    );
    expect(normalizeTypstMath('section + tack.r.double.not + "sect nleq0" + /* sect */ // nleq0\n#func(sect0)')).toBe(
      'section + tack.r.double.not + "sect nleq0" + /* sect */ // nleq0\n#func(sect0)',
    );
  });

  it('handles nested block comments and quotes inside line comments safely', () => {
    expect(normalizeTypstMath('/* a /* 1 0 */ 2 0 */ 3 0')).toBe('/* a /* 1 0 */ 2 0 */ 30');
    expect(normalizeTypstMath('// "\n#text[abc]')).toBe('// "\n"abc"');
  });

  it('wraps bare display/inline keywords and normalizes legacy style calls', () => {
    expect(normalizeTypstMath('display integral_(0)^(1) f (x)thin dif x')).toBe(
      'display(integral_(0)^(1) f (x)thin dif x)',
    );
    expect(normalizeTypstMath('inline integral_(0)^(1) f (x)thin dif x')).toBe(
      'inline(integral_(0)^(1) f (x)thin dif x)',
    );
    expect(normalizeTypstMath('display (x + y)^(2)')).toBe('display((x + y)^(2))');
    expect(normalizeTypstMath('display(frac(1, 2))')).toBe('display(frac(1, 2))');
    expect(normalizeTypstMath('scriptstyle(x + y) + scriptscriptstyle(z)')).toBe('script(x + y) + sscript(z)');
    expect(normalizeTypstMath('scriptstyle(a + scriptscriptstyle(b))')).toBe('script(a + sscript(b))');
    expect(normalizeTypstMath('display, scriptstyle(), inline')).toBe(', , ');
    expect(normalizeTypstMath('display')).toBe('');
    expect(normalizeTypstMath('inline')).toBe('');
  });

  it('stops bare display/inline wrapping at commas, semicolons, alignment tabs, line breaks, and closing delimiters', () => {
    expect(normalizeTypstMath('display 1/2, x > 0')).toBe('display(1/2), x > 0');
    expect(normalizeTypstMath('display 1/2; x > 0')).toBe('display(1/2); x > 0');
    expect(normalizeTypstMath('cases(display 1/x\\, & x > 0, 0\\, & x <= 0)')).toBe(
      'cases(display(1/x\\,) & x > 0, 0\\, & x <= 0)',
    );
    expect(normalizeTypstMath('display integral_(0)^(1) f(x)d x & = 1 \\ display sum_(i = 1)^(n) i & = n')).toBe(
      'display(integral_(0)^(1) f(x)d x) & = 1 \\ display(sum_(i = 1)^(n) i) & = n',
    );
    expect(normalizeTypstMath('(display 1/2) + frac(display 1 + 1/x, display 2 + 1/y)')).toBe(
      '(display(1/2)) + frac(display(1 + 1/x), display(2 + 1/y))',
    );
    expect(normalizeTypstMath('a + display sum_(i = 1)^(n) 1/i + inline integral_(0)^(1) x thin d x')).toBe(
      'a + display(sum_(i = 1)^(n) 1/i + inline(integral_(0)^(1) x thin d x))',
    );
  });

  it('restores brace scopes using styleEndMarker and ignores display/inline in opaque spans', () => {
    expect(
      normalizeTypstMath('display integral_(0)^(1) f (x)thin d x #text[MARK] + 1/2', { styleEndMarker: 'MARK' }),
    ).toBe('display(integral_(0)^(1) f (x)thin d x) + 1/2');
    expect(normalizeTypstMath('display a inline b #text[MARK] c #text[MARK] + d', { styleEndMarker: 'MARK' })).toBe(
      'display(a inline(b) c) + d',
    );
    expect(normalizeTypstMath('"display x" + /* inline y */ `display z` + #func(display x) %')).toBe(
      '"display x" + /* inline y */ `display z` + #func(display x) \\%',
    );
  });
});

describe('preprocessLatexMath', () => {
  it('rewrites upright text commands before conversion', () => {
    expect(preprocessLatexMath('\\textbf{ABC}')).toBe('\\boldsymbol{\\text{ABC}}');
    expect(preprocessLatexMath('\\textrm{ABC}')).toBe('\\text{ABC}');
    expect(preprocessLatexMath('\\textnormal{a b}')).toBe('\\text{a b}');
  });

  it('leaves other commands and escaped commands alone', () => {
    expect(preprocessLatexMath('\\mathbf{ABC}')).toBe('\\mathbf{ABC}');
    expect(preprocessLatexMath('\\mathrm{d}x')).toBe('\\mathrm{d}x');
    expect(preprocessLatexMath('\\\\textbf{ABC}')).toBe('\\\\textbf{ABC}');
  });

  it('rewrites commands whose Typst output would be invalid', () => {
    expect(preprocessLatexMath('\\textsf{ABC}')).toBe('\\mathsf{ABC}');
    expect(preprocessLatexMath('\\mathnormal{ABC}')).toBe('ABC');
  });

  it('keeps arguments containing nested braces intact', () => {
    expect(preprocessLatexMath('\\textbf{a{x}b}')).toBe('\\boldsymbol{\\text{a{x}b}}');
  });

  it('rewrites \\lt and \\gt to < and > without affecting \\ltimes, \\gtrless, \\\\lt, or \\text{...}', () => {
    expect(preprocessLatexMath('0 \\le i \\lt n')).toBe('0 \\le i < n');
    expect(preprocessLatexMath('i \\gt 0')).toBe('i > 0');
    expect(preprocessLatexMath('i\\lt0 + j\\gt1')).toBe('i<0 + j>1');
    expect(preprocessLatexMath('\\left\\lt x \\right\\gt')).toBe('\\left< x \\right>');
    expect(preprocessLatexMath('a \\ltimes b + c \\gtrless d + \\\\lt + \\text{a \\lt b}')).toBe(
      'a \\ltimes b + c \\gtrless d + \\\\lt + \\text{a \\lt b}',
    );
    expect(preprocessLatexMath('\\text{keep \\textbf{bold} and \\frac{1}{n}x}')).toBe(
      '\\text{keep \\textbf{bold} and \\frac{1}{n}x}',
    );
  });

  it('inserts separating space after \\frac/\\tfrac before gluing tokens without breaking scripts or punctuation', () => {
    expect(preprocessLatexMath('\\frac{1}{n}\\sum_{i=1}^n X_i')).toBe('\\frac{1}{n} \\sum_{i=1}^n X_i');
    expect(preprocessLatexMath('\\frac{A}{\\sigma}e^{x}')).toBe('\\frac{A}{\\sigma} e^{x}');
    expect(preprocessLatexMath('\\frac{x}{z}P')).toBe('\\frac{x}{z} P');
    expect(preprocessLatexMath('\\frac{2}{n}Z_\\alpha')).toBe('\\frac{2}{n} Z_\\alpha');
    expect(preprocessLatexMath('\\frac{1}{x}(y)')).toBe('\\frac{1}{x} (y)');
    expect(preprocessLatexMath('\\frac{1}{n}\\left(\\sum_{i=1}^n X_i\\right)')).toBe(
      '\\frac{1}{n} \\left(\\sum_{i=1}^n X_i\\right)',
    );
    expect(preprocessLatexMath('\\frac{1}{x}0')).toBe('\\frac{1}{x} 0');
    expect(preprocessLatexMath('\\frac{1}{n}\\,x')).toBe('\\frac{1}{n} \\,x');
    expect(preprocessLatexMath('\\frac{a}{b}\\frac{c}{d}')).toBe('\\frac{a}{b} \\frac{c}{d}');
    expect(preprocessLatexMath('\\tfrac{1}{n}\\sum_{i=1}^n X_i')).toBe('\\tfrac{1}{n} \\sum_{i=1}^n X_i');
    expect(preprocessLatexMath('\\frac1n\\sum_{i=1}^n X_i')).toBe('\\frac1n \\sum_{i=1}^n X_i');
    expect(preprocessLatexMath('{\\frac{1}{n}}\\sum_{i=1}^n X_i')).toBe('{\\frac{1}{n}} \\sum_{i=1}^n X_i');
    expect(preprocessLatexMath("\\frac{1}{n}^2 + \\frac{1}{n}_i + \\frac{1}{n}' + \\frac{1}{n}\\\\ x")).toBe(
      "\\frac{1}{n}^2 + \\frac{1}{n}_i + \\frac{1}{n}' + \\frac{1}{n}\\\\ x",
    );
  });
});
