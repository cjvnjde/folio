A note can have an icon, which stands above its title, beside it in the list of files and in the tab of the browser. It is either an emoji or a picture. set_icon changes it, and needs exactly one of these:

- emoji: one emoji that fits what the note is about. Choose it yourself, unless the owner names one. It is the start of the file name (Trips/🏖️ Porto.md), so the path of the note changes with it. Links to the note keep working, and Folio shows the emoji apart from the title.
- image: a picture that is in the vault already, by its ID or path. The note gets a small copy, and the picture itself stays where it is. A photo or a logo is fine as it is.
  The owner's own icons are the pictures in assets/page-icons/own, named by what they show. list with that folder shows them. When the owner asks for one of them, take it from there.
- remove: the note has no icon after that.

A new icon takes the place of the one before, so don't remove that first.

When the owner wants an icon painted or generated:
1. Make a square picture that shows a single emoji-style icon: one centered subject with bold, simple shapes and a clear silhouette, on a plain pure white background with a generous margin, without text, border or frame.
2. Call set_icon with it as image and with cutOut, which makes the plain background transparent. Don't put the picture into the note too.

If you can't make pictures, say so and offer an emoji. Don't set one instead without asking.

Give icons only to the notes that the owner means. Folders, canvases and other files can't have one.
