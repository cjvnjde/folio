// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { countGaps, fromField, readable, toField } from './equationLatex'
import { fitsField } from './testing'

describe('LaTeX of the formula field', () => {
  it('says what is missing in a way that every Markdown app shows', () => {
    expect(fromField('\\frac{\\placeholder{}}{2}')).toBe('\\frac{\\square}{2}')
    expect(fromField('\\placeholder{}x+\\placeholder[a]{}')).toBe('\\square x+\\square')
    expect(toField('\\frac{\\square}{2}+\\squarefoo')).toBe('\\frac{\\placeholder{}}{2}+\\squarefoo')
  })

  it.each([
    ['x^{}', 'x^{\\square}'],
    ['\\sum_{}^{n}', '\\sum_{\\square}^{n}'],
    ['\\frac{}{2}', '\\frac{\\square}{2}'],
    ['\\frac{\\frac{a}{b}}{}', '\\frac{\\frac{a}{b}}{\\square}'],
    ['\\frac{}{}', '\\frac{\\square}{\\square}'],
    ['\\frac1{}', '\\frac1{\\square}'],
    ['\\sqrt[3]{}', '\\sqrt[3]{\\square}'],
    ['\\frac{\\}}{}', '\\frac{\\}}{\\square}'],
  ])('marks what was emptied in %s', (latex, text) => {
    expect(fromField(latex)).toBe(text)
  })

  it('counts the parts that show nothing', () => {
    expect(countGaps('\\frac{}{x^{}}+\\sqrt{\\placeholder{}}')).toBe(2)
    expect(countGaps('x^2')).toBe(0)
    expect(countGaps('')).toBe(1)
  })

  it.each(['{}_1F_2', 'x^2{}', '\\text{}', '\\{\\}', '\\frac12'])('leaves %s as it is', (latex) => {
    expect(fromField(latex)).toBe(latex)
  })

  it.each([
    ['x^2^3', 'x^2{}^3'],
    ['x^{2}_1^{3}y^4', 'x^{2}_1{}^{3}y^4'],
    ['\\frac{x^{2}^{y_1_2}}{2}^{2}', '\\frac{x^{2}{}^{y_1{}_2}}{2}^{2}'],
    ['x_\\alpha_\\beta', 'x_\\alpha{}_\\beta'],
  ])('gives the second power or index in %s a base of its own', (latex, text) => {
    expect(fromField(latex)).toBe(text)
    expect(fromField(text)).toBe(text)
  })

  it('has no command that KaTeX does not know', () => {
    expect(fromField('\\exponentialE^{\\imaginaryI x}\\differentialD x')).toBe('e^{ix}dx')
    expect(fromField('f^{\\doubleprime}')).toBe('f^{\\prime\\prime}')
    expect(fromField('\\mleft(x\\mright)')).toBe('\\left(x\\right)')
    expect(readable({ dx: '\\differentialD x', jj: { value: '\\imaginaryJ' }, '>=': '\\ge' })).toEqual({
      '>=': '\\ge',
    })
  })
})

describe('what the formula field can show', () => {
  it.each([
    'x^2',
    '\\frac{\\square}{2}',
    '\\dots',
    '\\sum_{\\substack{i<j\\\\j<n}}',
    '\\begin{cases}a & b\\\\ c & d\\end{cases}',
    '5\\%',
    '\\boldsymbol{\\beta}x',
    '\\bm\\beta_{x}',
    '\\mathbf{x}\\alpha',
    '\\mathbf{x_{1}^\\top}',
    '\\mathbf{A\\,B}',
    '\\mathrm{km\\,h^{-1}}',
    '\\textcolor{red}{x}',
    '\\begin{pmatrix*}a & b\\end{pmatrix*}',
  ])('takes %s', (latex) => expect(fitsField(latex)).toBe(true))

  it.each([
    'a \\tag{1}',
    '\\def\\R{x}\\R',
    '\\foo',
    '\\left( a',
    '\\begin{foo}a\\end{foo}',
    'x % the mean',
    'a\\\\% b',
    '\\bm{x}',
    '\\boldsymbol x',
    '\\boldsymbol{\\hat{y}}',
    '\\mathbf\\alpha',
    '\\mathbf{\\hat{x}}',
    '\\mathbf{x_{1}\\cdot y}',
    'a + \\color{red}{b}',
    '{\\bf x} + y',
    '\\it x',
    '\\href{https://example.com}{x}',
    '\\begin{equation}x\\end{equation}',
    '\\begin{equation*}x\\end{equation*}',
    '\\begin{pmatrix*}[r]a & b\\end{pmatrix*}',
  ])('leaves %s to its LaTeX', (latex) => expect(fitsField(latex)).toBe(false))
})
