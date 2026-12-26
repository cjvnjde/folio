package tools

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const article = `<?xml version="1.0"?><!DOCTYPE pmc-articleset PUBLIC "-//NLM//DTD ARTICLE SET 2.0//EN" "https://example/a.dtd"><pmc-articleset><article xmlns:xlink="http://www.w3.org/1999/xlink">
<front><journal-meta><journal-title>Films</journal-title></journal-meta><article-meta><article-id pub-id-type="doi">10.1/x</article-id>
<title-group><article-title>Slow <italic>films</italic> &amp; sleep</article-title></title-group>
<contrib-group><contrib><name><surname>Lind</surname><given-names>Anna</given-names></name><email>anna@example.org</email><xref ref-type="aff">1</xref></contrib>
<contrib><name><surname>Berg</surname><given-names>Leo</given-names></name></contrib></contrib-group>
<pub-date><day>7</day><month>3</month><year>2021</year></pub-date><volume>8</volume>
<abstract><p>They help.</p></abstract></article-meta></front>
<body><sec><title>Methods</title><p>We asked 48 people<sup><xref ref-type="bibr" rid="b1">1</xref></sup>.</p>
<sec><title>People</title><p>All were <bold>awake</bold>. <inline-formula><tex-math>\documentclass{minimal} \begin{document}$x^2$\end{document}</tex-math></inline-formula></p></sec></sec>
<table-wrap><label>Table 1</label><caption><p>Hours.</p></caption><table><tr><th>Film</th><th>Hours</th></tr><tr><td>One</td><td>7.5</td></tr></table></table-wrap></body>
<back><ref-list><title>Refs</title><ref id="b1"><label>1.</label><element-citation><person-group><name><surname>Ferro</surname><given-names>M</given-names></name></person-group><article-title>Naps</article-title><source>Sleep</source><year>2019</year><fpage>1</fpage><lpage>22</lpage><pub-id pub-id-type="pmid">5</pub-id><pub-id pub-id-type="doi">10.1/naps</pub-id></element-citation></ref></ref-list></back></article></pmc-articleset>`

func TestAPaperOfPubMedCentral(t *testing.T) {
	asked, body := 0, article
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if asked++; r.URL.String() != "/efetch.fcgi?db=pmc&id=6206141" {
			t.Error(r.URL)
		}
		fmt.Fprint(w, body)
	}))
	defer server.Close()
	a := NewWebAccess(WebConfig{})
	a.pubMed, a.pause = server.URL, 0
	c := &Call{Context: t.Context(), Web: a}
	const want = `# Slow films & sleep

Lind Anna, Berg Leo

## Abstract

They help.

## Methods

We asked 48 people[1].

### People

All were **awake**. $x^2$

**Table 1**

Hours.

| Film | Hours |
|---|---|
| One | 7.5 |

## References

- [1] Ferro M, Naps, Sleep, 2019, https://doi.org/10.1/naps`
	const page = "https://pmc.ncbi.nlm.nih.gov/articles/PMC6206141/"
	out, err := openURL.Run(c, []byte(`{"url":"https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6206141/pdf/main.pdf"}`))
	if err != nil || out["text"] != want || out["title"] != "Slow films & sleep" || out["date"] != "2021-03-07" || out["url"] != page {
		t.Errorf("%v %v\n%s", out, err, out["text"])
	}
	if got, err := a.Quoted(t.Context(), page, "We asked 48 people"); !got.Found || err != nil || asked != 1 {
		t.Error(got, err)
	}
	// Some publishers let only people read.
	body = article[:strings.Index(article, "<body>")] + "</article></pmc-articleset>"
	if _, err := openURL.Run(c, []byte(`{"url":"https://europepmc.org/articles/PMC6206141"}`)); err != errOnlyBrowser {
		t.Error(err)
	}
}

// Many journals give a formula only as MathML, put a letter to the author in the same
// file, and have one date for the paper and one for the web.
func TestAPaperWithMoreThanItsText(t *testing.T) {
	page, err := readArticle([]byte(`<article xmlns:mml="http://www.w3.org/1998/Math/MathML"><front><article-meta><title-group><article-title>The paper</article-title></title-group>
<pub-date pub-type="ppub"><month>3</month><year>2013</year></pub-date><pub-date pub-type="epub"><day>26</day><month>12</month><year>2012</year></pub-date></article-meta></front>
<body><p>We set <inline-formula><mml:math><mml:mi>α</mml:mi><mml:mo>=</mml:mo><mml:mn>0.05</mml:mn><mml:mfenced close="]"><mml:mi>n</mml:mi><mml:mi>m</mml:mi></mml:mfenced></mml:math></inline-formula> for all 10<sup>3</sup> tests<sup>2</sup> of 48<sup><xref ref-type="bibr">1</xref></sup>.</p>
<table><tr><th>Dose</th><th>n</th></tr><tr><td>10<break/>20</td><td>7</td></tr></table></body>
<sub-article><front-stub><title-group><article-title>Decision letter</article-title></title-group></front-stub><body><p>We ask for more.</p></body></sub-article></article>`))
	const want = "# The paper\n\nWe set α=0.05(n,m] for all 10^3 tests2 of 48[1].\n\n| Dose | n |\n|---|---|\n| 10  <br />20 | 7 |"
	if err != nil || page.title != "The paper" || page.date != "2013-03" || page.text != want {
		t.Errorf("%q %q %v\n%s", page.title, page.date, err, page.text)
	}
}
