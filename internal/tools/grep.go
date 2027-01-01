package tools

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bmatcuk/doublestar/v4"
	"github.com/dlclark/regexp2/v2"
	"github.com/google/shlex"
	"github.com/spf13/pflag"

	"folio/internal/document"
	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/pdf"
	"folio/internal/vault"
)

// Every model knows ripgrep well. So this search takes the same patterns and flags, and
// its lines look the same. What it adds is the place of each match, from which the tools
// that read can go on. The model never gets a whole file for the sake of one line.

type grepArgs struct {
	Pattern string `json:"pattern" jsonschema:"Regular expression, also with lookaround"`
	Path    string `json:"path,omitempty" jsonschema:"File, folder or web address, by default the whole workspace"`
	Flags   string `json:"flags,omitempty" jsonschema:"Such as -i -C 3 -g '*.srt'"`
	Offset  int    `json:"offset,omitempty" jsonschema:"nextOffset of the part before"`
}

var grep = Define(Tool{
	Name: "grep",
	Description: "Search notes, text files, PDFs, DOCX/XLSX/PPTX/EPUB/IPYNB and web pages as rg does. Returns matching lines (905: match, 904- context). " +
		"Flags: -i -S -w -x -F -v -U -o -l -c -m N -A N -B N -C N -g GLOB. " +
		"Pass from to read, offset to read_asset/open_url, page for PDFs. Folder search needs a glob for PDFs/docs (e.g. -g '*.pdf', -g '*.docx').",
	Activity: "Searching the text…", Did: "Searched for", Needs: []Scope{Read},
}, func(c *Call, in grepArgs) (Fields, error) {
	if in.Pattern == "" || len(in.Pattern) > 1024 {
		return nil, problem("invalid_query", "Use a pattern of 1 to 1024 bytes.")
	}
	if in.Offset < 0 {
		return nil, problem("invalid_offset", "Pass nextOffset unchanged.")
	}
	flags, err := flagsOf(in.Flags)
	if err != nil {
		return nil, err
	}
	re, err := flags.compile(in.Pattern)
	if err != nil {
		return nil, problem("invalid_query", "This pattern can't be used: "+err.Error()+". Use -F for plain text.")
	}
	var page source
	if OnTheWeb(in.Path) {
		// The time that a site takes is not that of the search.
		if page, err = c.webText(in.Path); err != nil {
			return nil, err
		}
	}
	ctx, cancel := context.WithTimeout(c.Context, grepTime)
	defer cancel()
	s := &grepper{flags: flags, re: re, ctx: ctx, skip: in.Offset, offset: in.Offset, room: cmp.Or(c.Limits.Text, grepBytes), out: Fields{}, files: []Fields{}}
	if page.text != "" {
		err = s.page(page)
	} else {
		err = s.search(c, in.Path)
	}
	switch {
	case c.Context.Err() != nil:
		return nil, c.Context.Err()
	case errors.Is(err, errSlow) && len(s.files) == 0:
		return nil, problem("too_slow", "The search takes too long. Use a simpler pattern, or name the file or folder in path.")
	case errors.Is(err, errSlow):
		s.out["incomplete"] = "The search took too long, so later files are missing. Name a folder or file in path."
	case err != nil:
		return nil, err
	}
	s.out["files"] = s.files
	return s.out, nil
})

const (
	grepTime = 20 * time.Second
	// One match may not take longer. Some patterns never end otherwise.
	matchTime = 2 * time.Second

	// What an answer holds, unless the caller has other limits.
	grepBytes, grepMatches = 32 << 10, 50
	// The context that one match can have, in lines.
	maxContext = 100

	// A longer line is cut to what is around its matches. A paragraph is one line.
	lineBytes, aroundMatch = 480, 160

	// A larger text is left out.
	maxSearched = 32 << 20
)

var errSlow = errors.New("the search takes too long")

// grepFlags are those of ripgrep that make sense here.
type grepFlags struct {
	ignoreCase, smartCase, word, line, fixed, invert, multiline, dotAll, only, files, count, countMatches bool
	most, after, before                                                                                   int
	globs                                                                                                 []string
}

func flagsOf(text string) (f grepFlags, err error) {
	args, err := shlex.Split(text)
	if err != nil {
		return f, problem("invalid_arguments", "Close the quotes in flags.")
	}
	// A model forgets the first dash now and then.
	if len(args) > 0 && dashless.MatchString(args[0]) {
		args[0] = "-" + args[0]
	}
	set := pflag.NewFlagSet("grep", pflag.ContinueOnError)
	set.SetOutput(io.Discard)
	set.Usage = func() {}
	set.BoolVarP(&f.ignoreCase, "ignore-case", "i", false, "")
	set.BoolVarP(&f.smartCase, "smart-case", "S", false, "")
	set.BoolVarP(&f.word, "word-regexp", "w", false, "")
	set.BoolVarP(&f.line, "line-regexp", "x", false, "")
	set.BoolVarP(&f.fixed, "fixed-strings", "F", false, "")
	set.BoolVarP(&f.invert, "invert-match", "v", false, "")
	set.BoolVarP(&f.multiline, "multiline", "U", false, "")
	set.BoolVar(&f.dotAll, "multiline-dotall", false, "")
	set.BoolVarP(&f.only, "only-matching", "o", false, "")
	set.BoolVarP(&f.files, "files-with-matches", "l", false, "")
	set.BoolVarP(&f.count, "count", "c", false, "")
	set.BoolVar(&f.countMatches, "count-matches", false, "")
	set.IntVarP(&f.most, "max-count", "m", 0, "")
	set.IntVarP(&f.after, "after-context", "A", 0, "")
	set.IntVarP(&f.before, "before-context", "B", 0, "")
	around := set.IntP("context", "C", 0, "")
	set.StringArrayVarP(&f.globs, "glob", "g", nil, "")
	include := set.StringArray("include", nil, "")
	exclude := set.StringArray("exclude", nil, "")
	types := set.StringArrayP("type", "t", nil, "")
	// What it does anyway, also for a model that thinks of grep.
	for name, short := range map[string]string{"line-number": "n", "with-filename": "H", "recursive": "r", "pcre2": "P", "extended-regexp": "E", "case-sensitive": "s", "no-heading": "", "heading": ""} {
		set.BoolP(name, short, false, "")
	}
	if err := set.Parse(args); err != nil {
		return f, problem("invalid_arguments", "There is no such flag here: "+err.Error()+". Use those in the description of grep.")
	}
	if set.NArg() > 0 {
		return f, problem("invalid_arguments", "flags has only flags with their dashes, such as -i -C 2. Put the regular expression into pattern, and the file, folder or address into path. Then search again.")
	}
	if !set.Changed("after-context") {
		f.after = *around
	}
	if !set.Changed("before-context") {
		f.before = *around
	}
	if min(f.most, f.after, f.before) < 0 || max(f.after, f.before) > maxContext {
		return f, problem("invalid_arguments", fmt.Sprintf("Use up to %d lines of context, and no numbers below 0.", maxContext))
	}
	// The last one that fits counts, so the files that are asked for come before those to leave out.
	wanted := *include
	for _, kind := range *types {
		ending, ok := fileTypes[kind]
		if !ok {
			ending = kind
		}
		wanted = append(wanted, "*."+ending)
	}
	f.globs = append(wanted, f.globs...)
	for _, glob := range *exclude {
		f.globs = append(f.globs, "!"+glob)
	}
	for i, glob := range f.globs {
		// Few owners care about the case of an extension.
		f.globs[i] = strings.ToLower(links.Form(glob))
		if !doublestar.ValidatePattern(strings.TrimPrefix(glob, "!")) {
			return f, problem("invalid_arguments", "This is no valid glob: "+glob)
		}
	}
	return f, nil
}

var (
	dashless = regexp.MustCompile(`^[iSwxFvUolcnHrPEs]+$`)
	// The engine has the features of Perl, but not all ways to write them that ripgrep knows.
	asRipgrep = strings.NewReplacer(
		"(?P<", "(?<",
		"[:alpha:]", `\p{L}`, "[:alnum:]", `\p{L}\p{N}`, "[:digit:]", `\d`, "[:space:]", `\s`, "[:upper:]", `\p{Lu}`,
		"[:lower:]", `\p{Ll}`, "[:punct:]", `\p{P}\p{S}`, "[:word:]", `\w`, "[:blank:]", ` \t`, "[:xdigit:]", "0-9A-Fa-f",
	)
	// What has a capital letter in a pattern without meaning one.
	escapes = regexp.MustCompile(`\\(?:[pP]\{[^}]*\}|.)`)
)

func (f grepFlags) compile(pattern string) (*regexp2.Regexp, error) {
	build := func(pattern string) (*regexp2.Regexp, error) {
		options, letters := regexp2.None, pattern
		if !f.fixed {
			letters = escapes.ReplaceAllString(pattern, "")
		}
		if f.ignoreCase || f.smartCase && strings.ToLower(letters) == letters {
			options |= regexp2.IgnoreCase
		}
		if f.multiline {
			options |= regexp2.Multiline
		}
		if f.dotAll {
			options |= regexp2.Singleline
		}
		if f.fixed {
			pattern = regexp2.Escape(pattern)
		} else {
			pattern = asRipgrep.Replace(pattern)
			// Alone, so that a mistake is not one of what comes around it.
			if _, err := regexp2.Compile(pattern, options); err != nil {
				return nil, err
			}
		}
		switch {
		case f.line:
			pattern = `^(?:` + pattern + `)$`
		case f.word:
			pattern = `(?<!\w)(?:` + pattern + `)(?!\w)`
		}
		re, err := regexp2.Compile(pattern, options)
		if err == nil {
			re.MatchTimeout = matchTime
		}
		return re, err
	}
	// The lines are compared in this form too, see links.Form.
	re, err := build(links.Form(pattern))
	if err != nil {
		// A range of characters can end before it starts then.
		return build(pattern)
	}
	return re, nil
}

// fileTypes are the types of ripgrep that are not called like the ending of their files.
var fileTypes = map[string]string{
	"markdown": "{md,markdown}", "html": "{html,htm}", "yaml": "{yaml,yml}", "text": "txt", "tex": "{tex,bib}",
	"python": "py", "javascript": "js", "typescript": "ts",
}

// wants tells whether the globs let a file through, and whether one of them asks for it.
// As in ripgrep, one without a slash is about the name alone, and the last one counts. One
// that leaves out a folder leaves out all in it.
func (f grepFlags) wants(folder, name string) (wanted, asked bool) {
	name = strings.ToLower(links.Form(name))
	below := strings.TrimPrefix(name, strings.ToLower(links.Form(folder))+"/")
	wanted = !slices.ContainsFunc(f.globs, func(glob string) bool { return !strings.HasPrefix(glob, "!") })
	for _, glob := range f.globs {
		glob, without := strings.CutPrefix(glob, "!")
		if without {
			glob = strings.TrimSuffix(glob, "/")
		}
		alone := !strings.Contains(glob, "/")
		glob = strings.TrimPrefix(glob, "/")
		fits := func(at string) bool {
			if alone {
				at = path.Base(at)
			}
			return doublestar.MatchUnvalidated(glob, at)
		}
		found := fits(name) || fits(below)
		if without {
			whole, part := name, below
			for range strings.Count(below, "/") {
				whole, part = path.Dir(whole), path.Dir(part)
				found = found || fits(whole) || fits(part)
			}
		}
		if found {
			wanted, asked = !without, !without
		}
	}
	return wanted, asked
}

// A grepper is one search.
type grepper struct {
	flags grepFlags
	re    *regexp2.Regexp
	ctx   context.Context

	skip, offset int // the matches that the caller has already
	shown, room  int // how many this answer has, and how many bytes are left
	full         bool
	out          Fields
	files        []Fields
}

// OnTheWeb tells whether a path is an address of the web, and not a copied Folio link.
func OnTheWeb(name string) bool {
	_, ours := linked(name)
	return strings.Contains(name, "://") && !ours
}

func (s *grepper) search(c *Call, name string) error {
	if name = strings.TrimSpace(name); strings.Trim(name, "./") == "" {
		return s.folder(c, c.Folder)
	}
	if a, inside, err := c.archive(name, true); err != nil {
		return err
	} else if a != nil {
		defer a.Close()
		return s.zip(c, a, inside)
	}
	e, ok := c.entry(strings.TrimSuffix(name, "/"))
	switch {
	case !ok || e.Deleted:
		return errNotFound
	case e.Kind == vault.KindFolder:
		return s.folder(c, e.Path)
	}
	text, err := c.searchable(s.ctx, e)
	if err != nil {
		return err
	}
	return s.in(Fields{"path": e.Path}, text)
}

func (s *grepper) folder(c *Call, folder string) error {
	entries, _ := c.Files.Tree()
	entries = slices.DeleteFunc(entries, func(e vault.Entry) bool {
		return e.Deleted || e.Kind == vault.KindFolder || !Inside(folder, e.Path)
	})
	return s.all(folder, entries, func(i int) (searched, error) { return c.searchable(s.ctx, entries[i]) })
}

// zip searches one file in a ZIP, or all below a folder of it.
func (s *grepper) zip(c *Call, a *archive, name string) error {
	text := func(f packed) (searched, error) {
		most := int64(maxSearched)
		if strings.EqualFold(path.Ext(f.path), ".pdf") {
			most = pdf.MaxBytes
		} else if document.Supported(f.path) {
			most = document.MaxBytes
		}
		data, err := f.read(most)
		if err != nil {
			return searched{}, err
		}
		file := a.unpacked(f, data)
		if file.entry.Kind == vault.KindNote {
			doc, err := file.note()
			return linesOf(doc.Text, true), err
		}
		return c.textIn(s.ctx, file.entry, file)
	}
	if f, ok := a.file(name); ok {
		found, err := text(f)
		if err != nil {
			return err
		}
		return s.in(Fields{"path": a.path + "/" + f.path}, found)
	}
	files, err := a.below(name)
	if err != nil {
		return err
	}
	entries := make([]vault.Entry, len(files))
	for i, f := range files {
		entries[i] = a.entry(f)
	}
	return s.all(strings.TrimSuffix(a.path+"/"+name, "/"), entries, func(i int) (searched, error) { return text(files[i]) })
}

// all searches the files of a folder. text reads one of them.
func (s *grepper) all(folder string, entries []vault.Entry, text func(int) (searched, error)) error {
	searched, pdfs, docs := 0, 0, 0
	for i, e := range entries {
		if s.ctx.Err() != nil {
			return errSlow
		}
		wanted, asked := s.flags.wants(folder, e.Path)
		isPDF := strings.EqualFold(path.Ext(e.Path), ".pdf")
		isDoc := document.Supported(e.Path)
		switch {
		case !wanted:
			continue
		case isPDF && !asked:
			pdfs++
			continue
		case isDoc && !asked:
			docs++
			continue
		case !isPDF && !isDoc && e.Kind != vault.KindNote && !vault.TextPath(e.Path):
			continue
		}
		text, err := text(i)
		if err != nil {
			if s.ctx.Err() != nil {
				return errSlow
			}
			if _, ok := AsProblem(err); ok {
				continue // such as a file that is no text, whatever its name says
			}
			return err
		}
		searched++
		if err := s.in(Fields{"path": e.Path}, text); err != nil {
			return err
		}
		if s.full {
			return nil
		}
	}
	s.out["filesSearched"] = searched
	if pdfs > 0 {
		s.out["pdfsNotSearched"] = pdfs
	}
	if docs > 0 {
		s.out["documentsNotSearched"] = docs
	}
	return nil
}

// webText is a page of the web that has text.
func (c *Call) webText(address string) (source, error) {
	if c.Web == nil {
		return source{}, &Problem{Code: "insufficient_scope", Message: "The owner did not allow this: the grant has no web scope.", Details: Fields{"requiredScope": Web}}
	}
	if u, err := url.Parse(address); err != nil || !webURL(u) {
		return source{}, errAddress
	}
	page, _, err := c.Web.page(c.Context, address, c.Since)
	if err == nil && page.text == "" {
		err = problem("unsupported", "There is no text at this address to search.")
	}
	return page, err
}

func (s *grepper) page(page source) error {
	about := Fields{"url": page.url}
	if page.title != "" {
		about["title"] = page.title
	}
	if page.starts != nil {
		return s.in(about, pagesOf(paper{page.title, page.text, page.starts}))
	}
	return s.in(about, linesOf(page.text, false))
}

// searched is a text as lines.
type searched struct {
	text   string
	lines  []string
	starts []int // of the lines in the text, or nothing for the pages of a PDF
	note   bool  // its places are in UTF-16 units
}

func linesOf(text string, note bool) searched {
	out := searched{text: text, note: note}
	at := 0
	for line := range strings.Lines(text) {
		out.starts = append(out.starts, at)
		at += len(line)
		if body, ended := strings.CutSuffix(line, "\n"); ended {
			line = strings.TrimSuffix(body, "\r")
		}
		out.lines = append(out.lines, line)
	}
	return out
}

// pagesOf has each page as one line: a PDF breaks its lines in the middle of a sentence.
func pagesOf(p paper) (out searched) {
	for i := range p.starts {
		_, text, _ := strings.Cut(p.page(i), "\n")
		out.lines = append(out.lines, strings.Join(strings.Fields(text), " "))
	}
	return out
}

// searchable is the text of a file.
func (c *Call) searchable(ctx context.Context, e vault.Entry) (searched, error) {
	if e.Kind == vault.KindNote {
		doc, err := c.note(e.ID)
		return linesOf(doc.Text, true), err
	}
	if IsCanvas(e.Path) {
		return searched{}, problem("unsupported", "This is a canvas. Look at it with read_canvas.")
	}
	f, e, err := c.asset(e.ID, 0)
	if err != nil {
		return searched{}, err
	}
	defer f.Close()
	return c.textIn(ctx, e, f)
}

// textIn is the text of an open file that is no note.
func (c *Call) textIn(ctx context.Context, e vault.Entry, f io.ReaderAt) (searched, error) {
	head := make([]byte, min(typeBytes, e.Size))
	if _, err := io.ReadFull(io.NewSectionReader(f, 0, int64(len(head))), head); err != nil {
		return searched{}, err
	}
	mime, most := http.DetectContentType(head), int64(maxSearched)
	isDoc := document.Supported(e.Path)
	switch {
	case mime == "application/pdf":
		most = pdf.MaxBytes
	case isDoc:
		most = document.MaxBytes
	case !TextFile(e.Path, mime):
		return searched{}, problem("unsupported", "This file has no text to search.")
	}
	if e.Size > most {
		return searched{}, problem("too_large", "This file is too large to search.")
	}
	data := make([]byte, e.Size)
	if _, err := io.ReadFull(io.NewSectionReader(f, 0, e.Size), data); err != nil {
		return searched{}, err
	}
	if mime == "application/pdf" {
		p, err := readPDF(ctx, c.PDFs, data)
		return pagesOf(p), err
	}
	if isDoc {
		v, err := readDocument(ctx, e.Path, data)
		if err != nil {
			return searched{}, err
		}
		return linesOf(v.text, false), nil
	}
	text := string(data)
	if !utf8.ValidString(text) || strings.Contains(text, "\x00") {
		return searched{}, problem("unsupported", "This file can't be searched, because its text is not in UTF-8.")
	}
	return linesOf(text, false), nil
}

// A hit is a line that counts, with the places in it that match, in bytes.
type hit struct {
	line    int
	matches []Span
	goesOn  bool // the match began in a line before
}

// in searches one text and adds what it finds to the answer.
func (s *grepper) in(about Fields, text searched) error {
	var hits []hit
	var err error
	if s.flags.multiline && text.starts != nil {
		hits, err = s.across(text)
	} else {
		hits, err = s.each(text)
	}
	if err != nil || len(hits) == 0 {
		return err
	}
	if s.flags.files || s.flags.count || s.flags.countMatches {
		if s.skip > 0 {
			s.skip--
			return nil
		}
		if s.shown == pageSize {
			s.stop()
			return nil
		}
		if !s.flags.files {
			about["count"] = len(hits)
			if s.flags.countMatches {
				n := 0
				for _, h := range hits {
					n += len(h.matches)
				}
				about["count"] = n
			}
		}
		s.shown++
		s.files = append(s.files, about)
		return nil
	}
	matches := []Fields{}
	add := func(at hit, body string) bool {
		if s.skip > 0 {
			s.skip--
			return true
		}
		if s.shown == grepMatches || s.shown > 0 && len(body) > s.room {
			s.stop()
			return false
		}
		s.shown++
		s.room -= len(body)
		one := text.place(at)
		one["text"] = body
		matches = append(matches, one)
		return true
	}
	if s.flags.only {
		s.onlyMatches(text, hits, add)
	} else {
		s.blocks(text, hits, add)
	}
	if len(matches) > 0 {
		about["matches"] = matches
		s.files = append(s.files, about)
	}
	return nil
}

func (s *grepper) stop() {
	s.full = true
	s.out["nextOffset"] = s.offset + s.shown
}

// place is where a tool can read on from a hit.
func (t searched) place(h hit) Fields {
	if t.starts == nil {
		return Fields{"page": h.line + 1}
	}
	at := t.starts[h.line]
	if len(h.matches) > 0 {
		at += h.matches[0].From
	}
	if t.note {
		return Fields{"from": offset.UTF16(t.text[:at])}
	}
	return Fields{"offset": at}
}

// onlyMatches gives each match by itself.
func (s *grepper) onlyMatches(text searched, hits []hit, add func(hit, string) bool) {
	for _, h := range hits {
		for _, m := range h.matches {
			if m.From == m.To {
				continue
			}
			match := text.lines[h.line][m.From:m.To]
			if short := offset.Left(match, lineBytes); short != match {
				match = short + " …"
			}
			if !add(hit{line: h.line, matches: []Span{m}}, fmt.Sprintf("%d:%s", h.line+1, match)) {
				return
			}
		}
	}
}

// blocks gives the lines with those around them. Those that touch are one block.
func (s *grepper) blocks(text searched, hits []hit, add func(hit, string) bool) {
	before, after := s.flags.before, s.flags.after
	if text.starts == nil {
		before, after = 0, 0 // The lines around one are whole pages.
	}
	size := func(line int, matches []Span) int { return len(clipped(text.lines[line], matches)) + len("10000:\n") }
	next := 0 // the first line that no block has
	for i := 0; i < len(hits); {
		first := i
		from, to := max(next, hits[i].line-before), min(len(text.lines)-1, hits[i].line+after)
		room := grepBytes/4 - size(hits[i].line, hits[i].matches)
		for line := from; line <= to; line++ {
			room -= size(line, nil)
		}
		for i++; i < len(hits); i++ {
			// Without context, each line has a place of its own.
			touches := hits[i].goesOn || before+after > 0 && hits[i].line-before <= to+1
			if !touches {
				break
			}
			end := min(len(text.lines)-1, max(to, hits[i].line+after))
			room -= size(hits[i].line, hits[i].matches)
			for line := to + 1; line <= end; line++ {
				room -= size(line, nil)
			}
			if room < 0 && !hits[i].goesOn {
				break // A block that is too long loses lines, and no match may be among them.
			}
			to = end
		}
		if i < len(hits) {
			to = min(to, hits[i].line-1)
		}
		next = to + 1
		if !add(hits[first], s.block(text, hits[first:i], from, to)) {
			return
		}
	}
}

func (s *grepper) block(text searched, hits []hit, from, to int) string {
	var lines []string
	size, main := 0, hits[0].line-from
	for at := from; at <= to; at++ {
		line := fmt.Sprintf("%d-%s", at+1, clipped(text.lines[at], nil))
		if len(hits) > 0 && hits[0].line == at {
			line = fmt.Sprintf("%d:%s", at+1, clipped(text.lines[at], hits[0].matches))
			hits = hits[1:]
		}
		lines = append(lines, line)
		size += len(line) + 1
	}
	// What is farthest from the match goes first.
	for size > grepBytes/4 && len(lines) > 1 {
		if main > len(lines)-1-main {
			size -= len(lines[0]) + 1
			lines, main = lines[1:], main-1
		} else {
			size -= len(lines[len(lines)-1]) + 1
			lines = lines[:len(lines)-1]
		}
	}
	return strings.Join(lines, "\n")
}

// clipped is a line, or if it is long, what is around the matches in it.
func clipped(line string, matches []Span) string {
	if len(line) <= lineBytes {
		return line
	}
	if len(matches) == 0 {
		return offset.Left(line, lineBytes) + " …"
	}
	var parts []Span
	size, left := 0, 0
	for i, m := range matches {
		m.To = m.From + len(offset.Left(line[m.From:m.To], lineBytes))
		part := Span{m.From - len(offset.Right(line[:m.From], aroundMatch)), m.To + len(offset.Left(line[m.To:], aroundMatch))}
		if n := len(parts); n > 0 && part.From <= parts[n-1].To {
			size += part.To - parts[n-1].To
			parts[n-1].To = part.To
		} else {
			size += part.To - part.From
			parts = append(parts, part)
		}
		if size > 3*lineBytes {
			left = len(matches) - 1 - i
			break
		}
	}
	var b strings.Builder
	for i, part := range parts {
		if i > 0 {
			b.WriteString(" … ")
		} else if part.From > 0 {
			b.WriteString("… ")
		}
		b.WriteString(strings.TrimSpace(line[part.From:part.To]))
	}
	if parts[len(parts)-1].To < len(line) {
		b.WriteString(" …")
	}
	if left > 0 {
		fmt.Fprintf(&b, " (%d more matches in this line)", left)
	}
	return b.String()
}

// each searches line by line.
func (s *grepper) each(text searched) (hits []hit, err error) {
	for i, line := range text.lines {
		if i%256 == 0 && s.ctx.Err() != nil {
			return nil, errSlow
		}
		found, err := s.re.FindAllStringIndex(links.Form(line), -1)
		if err != nil {
			return nil, errSlow
		}
		if (len(found) > 0) == s.flags.invert {
			continue
		}
		h := hit{line: i}
		for _, at := range found {
			h.matches = append(h.matches, written(line, at[0], at[1]))
		}
		if hits = append(hits, h); len(hits) == s.flags.most {
			break
		}
	}
	return hits, nil
}

// written is a match in the form of a line that is compared, in the line itself.
func written(line string, from, to int) Span {
	if links.Form(line) == line {
		return Span{from, to}
	}
	from, to = links.Written(line, from, to)
	return Span{from, to}
}

// across searches the whole text, for matches that go over the end of a line.
func (s *grepper) across(text searched) (hits []hit, err error) {
	forms, starts, at := make([]string, len(text.lines)), make([]int, len(text.lines)), 0
	for i, line := range text.lines {
		forms[i], starts[i] = links.Form(line), at
		at += len(forms[i]) + 1
	}
	found, err := s.re.FindAllStringIndex(strings.Join(forms, "\n"), -1)
	if err != nil {
		return nil, errSlow
	}
	lineAt := func(at int) int {
		i, exact := slices.BinarySearch(starts, at)
		if !exact {
			i--
		}
		return i
	}
	matched, count := map[int]bool{}, 0
	for _, m := range found {
		if count++; !s.flags.invert && s.flags.most > 0 && count > s.flags.most {
			break
		}
		// The line break at the end of a match brings no other line.
		first, last := lineAt(m[0]), lineAt(max(m[0], m[1]-1))
		for i := first; i <= last; i++ {
			matched[i] = true
			part := written(text.lines[i], max(0, m[0]-starts[i]), min(len(forms[i]), m[1]-starts[i]))
			if n := len(hits); n > 0 && hits[n-1].line == i {
				hits[n-1].matches = append(hits[n-1].matches, part)
				continue
			}
			hits = append(hits, hit{line: i, matches: []Span{part}, goesOn: i > first})
		}
	}
	if !s.flags.invert {
		return hits, nil
	}
	hits = nil
	for i := range text.lines {
		if !matched[i] {
			if hits = append(hits, hit{line: i}); len(hits) == s.flags.most {
				break
			}
		}
	}
	return hits, nil
}
