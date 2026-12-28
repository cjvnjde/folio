---
title: Diagrams
description: Draw flowcharts and sequence diagrams in a Folio note with the mouse. They are saved as Mermaid code.
---

Click a flowchart or a sequence diagram to edit it in its place. You move and connect parts with the mouse, and Folio writes the [Mermaid](https://mermaid.js.org) code for you.

## Flowcharts

Type `/flowchart` for a new one.

![A flowchart open for editing, with a selected box and the toolbar below it](../images/flowchart.webp)

| To… | Do this |
| --- | --- |
| Add a box | Click a circle at the side of a box, or double-click an empty place |
| Connect two boxes | Drag a circle of one box to the other |
| Write in a box or on an arrow | Double-click it, or select it and type |
| Change a shape, a line or its ends | Select it and use the toolbar |
| Move several boxes | <kbd>Shift</kbd>-click them, then drag |
| Put boxes in a group | Select them and use the group button |
| Tidy up | **Arrange**. Its menu has the direction |
| Get more room | The expand button gives the diagram the whole page |

A click beside the diagram closes it. So does <kbd>Escape</kbd>, which first lets go of what is selected. On a touchscreen, tap a box before you drag it.

## Sequence diagrams

A sequence diagram shows who says what to whom, from top to bottom. Type `/sequence`.

![A sequence diagram about booking a cabin, with a selected message](../images/sequence.webp)

| To… | Do this |
| --- | --- |
| Add a message | Drag from the line below someone to the line of someone else, then type |
| Add the answer | Press <kbd>Ctrl/⌘</kbd> <kbd>Enter</kbd> on a message |
| Add someone | Use the toolbar, or double-click an empty place |
| Change the order | Drag a message up or down, or a name to the side |
| Change who sends or gets a message | Drag the circles at its ends |
| Put messages in a loop or a choice | <kbd>Shift</kbd>-click them and choose **Loop**, or **Either or** in the menu beside it |

## Other diagrams

Folio shows all kinds of Mermaid diagrams. Those without an editor, such as Gantt charts, open as code with the `</>` button:

````markdown
```mermaid
pie title Budget
  "Train" : 180
  "Cabin" : 420
  "Food" : 150
```
````

## What is in the file

Ordinary Mermaid code, which GitHub and other apps show as well. Folio changes only the part that you changed, so your own code and comments stay. The place of a box that you moved is saved in the code too.

For a free drawing without rules, use a [canvas](canvases.md).
