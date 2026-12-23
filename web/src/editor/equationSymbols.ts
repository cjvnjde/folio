// What the toolbar of an equation can put into it.

export interface Part {
  /** `#@` takes what is selected, and `#?` is a part that is still missing. */
  latex: string
  name: string
}
export interface Group {
  name: string
  parts: Part[]
}

const parts = (...list: [latex: string, name: string][]): Part[] =>
  list.map(([latex, name]) => ({ latex, name }))

const cells = (environment: string) => `\\begin{${environment}}#? & #?\\\\ #? & #?\\end{${environment}}`

function letterName(command: string): string {
  if (command.startsWith('var')) return letterName(command.slice(3)) + ', other form'
  const capital = /^[A-Z]/.test(command)
  return capital ? 'Capital ' + command.toLowerCase() : command[0].toUpperCase() + command.slice(1)
}
const letters = (commands: string) =>
  parts(...commands.split(' ').map((command): [string, string] => ['\\' + command, letterName(command)]))

/** What most equations need. The other parts are in the menus. */
export const basics = parts(
  ['\\frac{#@}{#?}', 'Fraction'],
  ['#@^{#?}', 'Power'],
  ['#@_{#?}', 'Index'],
  ['\\sqrt{#@}', 'Square root'],
  ['\\sum_{#?}^{#?}', 'Sum'],
  ['\\int_{#?}^{#?}', 'Integral'],
)

export const matrices = 'Matrices'

export const menus: { name: string; face: string; groups: Group[] }[] = [
  {
    name: 'Structures',
    face: '(\\,)',
    groups: [
      {
        name: 'Basic',
        parts: parts(
          ['\\frac{#@}{#?}', 'Fraction'],
          ['#@^{#?}', 'Power'],
          ['#@_{#?}', 'Index'],
          ['#@_{#?}^{#?}', 'Index and power'],
          ['\\sqrt{#@}', 'Square root'],
          ['\\sqrt[#?]{#@}', 'Root'],
          ['\\binom{#@}{#?}', 'Binomial'],
          ['\\text{#?}', 'Text'],
        ),
      },
      {
        name: 'Sums, integrals and limits',
        parts: parts(
          ['\\sum_{#?}^{#?}', 'Sum'],
          ['\\prod_{#?}^{#?}', 'Product'],
          ['\\int_{#?}^{#?}', 'Integral'],
          ['\\int', 'Integral without limits'],
          ['\\iint', 'Double integral'],
          ['\\iiint', 'Triple integral'],
          ['\\oint', 'Contour integral'],
          ['\\lim_{#?}', 'Limit'],
          ['\\frac{d#@}{d#?}', 'Derivative'],
          ['\\frac{\\partial #@}{\\partial #?}', 'Partial derivative'],
          ['\\bigcup_{#?}^{#?}', 'Union of many'],
          ['\\bigcap_{#?}^{#?}', 'Intersection of many'],
        ),
      },
      {
        name: 'Brackets',
        parts: parts(
          ['\\left(#@\\right)', 'Parentheses'],
          ['\\left[#@\\right]', 'Brackets'],
          ['\\left\\{#@\\right\\}', 'Braces'],
          ['\\left|#@\\right|', 'Absolute value'],
          ['\\left\\|#@\\right\\|', 'Norm'],
          ['\\left\\lfloor #@\\right\\rfloor', 'Round down'],
          ['\\left\\lceil #@\\right\\rceil', 'Round up'],
          ['\\left\\langle #@\\right\\rangle', 'Angle brackets'],
        ),
      },
      {
        name: matrices,
        parts: parts(
          [cells('pmatrix'), 'Matrix'],
          [cells('bmatrix'), 'Matrix with brackets'],
          [cells('vmatrix'), 'Determinant'],
          [cells('cases'), 'Cases'],
        ),
      },
      {
        name: 'Marks',
        parts: parts(
          ['\\bar{#@}', 'Bar'],
          ['\\hat{#@}', 'Hat'],
          ['\\tilde{#@}', 'Tilde'],
          ['\\vec{#@}', 'Vector'],
          ['\\dot{#@}', 'Dot'],
          ['\\ddot{#@}', 'Two dots'],
          ['\\overline{#@}', 'Line above'],
          ['\\underbrace{#@}_{#?}', 'Brace below'],
        ),
      },
      {
        name: 'Functions',
        parts: parts(
          ['\\sin', 'Sine'],
          ['\\cos', 'Cosine'],
          ['\\tan', 'Tangent'],
          ['\\cot', 'Cotangent'],
          ['\\arcsin', 'Inverse sine'],
          ['\\arccos', 'Inverse cosine'],
          ['\\arctan', 'Inverse tangent'],
          ['\\det', 'Determinant of'],
          ['\\sinh', 'Hyperbolic sine'],
          ['\\cosh', 'Hyperbolic cosine'],
          ['\\tanh', 'Hyperbolic tangent'],
          ['\\log', 'Logarithm'],
          ['\\ln', 'Natural logarithm'],
          ['\\exp', 'Exponential'],
          ['\\min', 'Minimum'],
          ['\\max', 'Maximum'],
        ),
      },
    ],
  },
  {
    name: 'Symbols',
    face: '\\le',
    groups: [
      {
        name: 'Operators',
        parts: parts(
          ['\\pm', 'Plus or minus'],
          ['\\mp', 'Minus or plus'],
          ['\\times', 'Times'],
          ['\\div', 'Divided by'],
          ['\\cdot', 'Multiplication dot'],
          ['\\ast', 'Asterisk'],
          ['\\oplus', 'Circled plus'],
          ['\\otimes', 'Circled times'],
        ),
      },
      {
        name: 'Comparison',
        parts: parts(
          ['\\ne', 'Not equal'],
          ['\\approx', 'Approximately'],
          ['\\equiv', 'Identical to'],
          ['\\sim', 'Similar to'],
          ['\\cong', 'Congruent to'],
          ['\\propto', 'Proportional to'],
          ['\\le', 'Less than or equal'],
          ['\\ge', 'Greater than or equal'],
          ['\\ll', 'Much less than'],
          ['\\gg', 'Much greater than'],
          ['\\perp', 'Perpendicular to'],
          ['\\parallel', 'Parallel to'],
          ['\\mid', 'Divides, or given'],
          ['\\nmid', 'Does not divide'],
        ),
      },
      {
        name: 'Sets and logic',
        parts: parts(
          ['\\in', 'Element of'],
          ['\\notin', 'Not an element of'],
          ['\\subset', 'Subset'],
          ['\\subseteq', 'Subset or equal'],
          ['\\supset', 'Superset'],
          ['\\supseteq', 'Superset or equal'],
          ['\\cup', 'Union'],
          ['\\cap', 'Intersection'],
          ['\\setminus', 'Without'],
          ['\\emptyset', 'Empty set'],
          ['\\forall', 'For all'],
          ['\\exists', 'There exists'],
          ['\\neg', 'Not'],
          ['\\land', 'And'],
          ['\\lor', 'Or'],
          ['\\therefore', 'Therefore'],
          ['\\mathbb{N}', 'Natural numbers'],
          ['\\mathbb{Z}', 'Integers'],
          ['\\mathbb{Q}', 'Rational numbers'],
          ['\\mathbb{R}', 'Real numbers'],
          ['\\mathbb{C}', 'Complex numbers'],
        ),
      },
      {
        name: 'Arrows',
        parts: parts(
          ['\\to', 'Arrow right'],
          ['\\leftarrow', 'Arrow left'],
          ['\\leftrightarrow', 'Arrow both ways'],
          ['\\uparrow', 'Arrow up'],
          ['\\downarrow', 'Arrow down'],
          ['\\mapsto', 'Maps to'],
          ['\\rightleftharpoons', 'Reversible reaction'],
          ['\\xrightarrow{#?}', 'Arrow with text'],
          ['\\Rightarrow', 'Implies'],
          ['\\Leftarrow', 'Implied by'],
          ['\\Leftrightarrow', 'If and only if'],
        ),
      },
      {
        name: 'Other',
        parts: parts(
          ['\\infty', 'Infinity'],
          ['\\partial', 'Partial'],
          ['\\nabla', 'Nabla'],
          ['^{\\circ}', 'Degrees'],
          ['\\prime', 'Prime'],
          ['\\angle', 'Angle'],
          ['\\circ', 'Circle'],
          ['\\hbar', 'Reduced Planck constant'],
          ['\\ell', 'Script l'],
          ['\\ldots', 'Dots'],
          ['\\cdots', 'Centered dots'],
          ['\\vdots', 'Vertical dots'],
          ['\\ddots', 'Diagonal dots'],
        ),
      },
    ],
  },
  {
    name: 'Greek',
    face: '\\Omega',
    groups: [
      {
        name: 'Small',
        parts: letters(
          'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi rho sigma varsigma tau upsilon phi varphi chi psi omega',
        ),
      },
      {
        name: 'Capital',
        parts: letters('Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega'),
      },
    ],
  },
]
