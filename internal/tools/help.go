package tools

import (
	"io/fs"
	"path"
	"regexp"
	"slices"
	"strings"

	"go.yaml.in/yaml/v4"

	"folio/docs"
	"folio/internal/links"
)

// The guide is for the model, and the user docs are for the owner: how to use
// Folio and set it up. The model reads them to answer questions about that.

// website has the same pages, each at its name.
const website = "https://cjvnjde.github.io/folio/docs/"

type helpPage struct {
	Name        string `json:"page"`
	Description string `json:"description"`
	title, text string
}

var (
	helpPages = readHelp(docs.Pages)
	// The model can't see the pictures.
	helpPicture = regexp.MustCompile(`!\[[^\]]*\]\(\.\./images/[^)]*\)\s*`)
	helpLink    = regexp.MustCompile(`\]\(([^)#:\s]+)\.md(#[^)\s]*)?\)`)
)

// readHelp reads the pages in the order of their names.
func readHelp(files fs.FS) []helpPage {
	names, err := fs.Glob(files, "*/*.md")
	if err != nil {
		panic(err)
	}
	var pages []helpPage
	for _, name := range names {
		data, err := fs.ReadFile(files, name)
		if err != nil {
			panic(err)
		}
		text := string(data)
		header := links.Frontmatter(text)
		var about struct{ Title, Description string }
		if err := yaml.Load([]byte(strings.Trim(text[:header], "-\r\n")), &about); err != nil {
			panic(name + ": " + err.Error())
		}
		pages = append(pages, helpPage{strings.TrimSuffix(name, ".md"), about.Description, about.Title, text[header:]})
	}
	return pages
}

// helpPageNamed finds a page by its name or its address on the website.
func helpPageNamed(name string) (helpPage, bool) {
	name, _, _ = strings.Cut(strings.TrimPrefix(name, website), "#")
	name = strings.TrimSuffix(strings.Trim(name, "/"), ".md")
	at := slices.IndexFunc(helpPages, func(p helpPage) bool { return p.Name == name })
	if at < 0 {
		return helpPage{}, false
	}
	return helpPages[at], true
}

// markdown is the text for the model. Links lead to the website, so that they
// also work in an answer.
func (p helpPage) markdown() string {
	text := helpPicture.ReplaceAllString(p.text, "")
	return strings.TrimSpace(helpLink.ReplaceAllStringFunc(text, func(link string) string {
		parts := helpLink.FindStringSubmatch(link)
		to, ok := helpPageNamed(path.Join(path.Dir(p.Name), parts[1]))
		if !ok {
			return link // an example
		}
		return "](" + to.address() + parts[2] + ")"
	}))
}

func (p helpPage) address() string { return website + p.Name + "/" }

type helpArgs struct {
	Page string `json:"page,omitempty" jsonschema:"Name from the list, such as write/tables. Leave it out for the list."`
}

var help = Define(Tool{
	Name: "help",
	Description: "Read the user docs of Folio. ALWAYS call this before you answer how the owner does something in Folio, whether Folio can do it, where a button, shortcut or setting is, or why something in the app doesn't work. " +
		"Never answer that from memory or from what other apps do. Without a page you get the list of pages; then read those that fit. Link the page in your answer with its url. " +
		"Not for how you change notes yourself, which is in guide.",
	Activity: "Reading the docs…", Did: "Read the docs of Folio",
}, func(c *Call, in helpArgs) (Fields, error) {
	if in.Page == "" {
		return Fields{"pages": helpPages}, nil
	}
	page, ok := helpPageNamed(in.Page)
	if !ok {
		return nil, problem("not_found", "There is no such page. Call help without a page for the list.")
	}
	return Fields{"page": page.Name, "title": page.title, "url": page.address(), "text": page.markdown()}, nil
})
