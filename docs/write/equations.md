---
title: Equations
description: Write equations in a Folio note without LaTeX, or with it.
---

Type `/equation` and choose **Equation** for one inside a sentence, or **Equation block** for a larger one on a line of its own.

![An equation open for editing, with the toolbar of fractions, roots and symbols below it](../images/equation.webp)

You write the formula as it looks. The toolbar has the common parts, and its menus have brackets, matrices, symbols and Greek letters. Many things you can just type:

| Type | You get |
| --- | --- |
| `/` | A fraction |
| `^` and `_` | A power and an index |
| `sqrt` | A root |
| `alpha`, `pi` | α, π |
| `<=` | ≤ |

<kbd>Tab</kbd> and the arrow keys go from one part to the next. A faint box marks a part that is still missing. Press <kbd>Enter</kbd> or <kbd>Escape</kbd> to go on with the text, and click the equation to change it later.

## With LaTeX

The `</>` button shows the LaTeX. In a sentence, you can type it between dollar signs, such as `$n^2$`. In **Source**, you can also select LaTeX and choose **Equation** in the menu of the plus at the top. An equation with something that the field can't show, such as a comment or `\bm{x}`, opens as LaTeX. In the file, an equation is between dollar signs:

```markdown
The estimate is $n^2$.

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$
```
