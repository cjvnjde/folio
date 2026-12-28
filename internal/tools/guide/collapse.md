fold_sections collapses and opens headings and collapsible blocks for the owner, on all of their devices. The Markdown stays as it is. outline lists them, and tells which are collapsed now.

A collapsed heading hides everything up to the next heading of its level, with the smaller headings in it. So a collapsed title at the top of a note hides the whole note. When the owner wants an overview, collapse the headings of one level with level: the largest one that is there more than once, or the one that they name. Without level and sections, everything changes, which fits when they want everything open.

- Name single sections with their titles from outline. A title that is there twice stands for both, unless you give from.
- A heading or block without text below it can't be collapsed, and neither can long code.
- Change the text first, and collapse after that. A section that you edit opens, so that the owner sees what is new.
- A new heading starts open. A <details> block starts collapsed, unless it is <details open>.

To make a new part of a text that readers open when they need it, write <details> instead, as in the basics.
