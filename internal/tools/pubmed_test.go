package tools

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const (
	abstractSet = `<?xml version="1.0" ?><!DOCTYPE PubmedArticleSet PUBLIC "-//NLM//DTD PubMedArticle, 1st January 2025//EN" "https://example/a.dtd"><PubmedArticleSet>%s</PubmedArticleSet>`
	napPaper    = `<PubmedArticle><MedlineCitation><PMID Version="1">18275549</PMID><DateRevised><Year>2019</Year><Month>12</Month></DateRevised>
<Article PubModel="Print-Electronic"><Journal><JournalIssue CitedMedium="Internet"><Volume>17</Volume><Issue>1</Issue><PubDate><Year>2008</Year><Month>Mar</Month></PubDate></JournalIssue><Title>Journal of sleep research</Title></Journal>
<ArticleTitle>Naps, <i>CO</i><sub>2</sub> &amp; memory.</ArticleTitle><Pagination><StartPage>3</StartPage><MedlinePgn>3-10</MedlinePgn></Pagination>
<Abstract><AbstractText Label="METHODS" NlmCategory="METHODS">We asked <b>30</b>
 people &lt; 40 for <mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:msup><mml:mi>x</mml:mi><mml:mn>2</mml:mn></mml:msup></mml:math> words.</AbstractText><AbstractText Label="RESULTS">Six minutes help 176 × 10<sup>9</sup>/L and 10<sup>-<i>8</i></sup> on the 1<sup>st</sup> day.</AbstractText><CopyrightInformation>Copyright</CopyrightInformation></Abstract>
<AuthorList CompleteYN="Y"><Author><LastName>Lahl</LastName><ForeName>Olaf</ForeName><AffiliationInfo><Affiliation>olaf@example.org</Affiliation></AffiliationInfo></Author><Author><CollectiveName>The Nap Group</CollectiveName></Author></AuthorList>
<PublicationTypeList><PublicationType UI="D1">Randomized Controlled Trial</PublicationType><PublicationType UI="D2">Retracted Publication</PublicationType></PublicationTypeList>
<ArticleDate DateType="Electronic"><Year>2008</Year><Month>02</Month><Day>4</Day></ArticleDate></Article></MedlineCitation>
<PubmedData><ArticleIdList><ArticleId IdType="pubmed">18275549</ArticleId><ArticleId IdType="doi">10.1111/naps</ArticleId><ArticleId IdType="pmc">PMC102472</ArticleId></ArticleIdList>
<ReferenceList><Reference><ArticleIdList><ArticleId IdType="doi">10.1/other</ArticleId></ArticleIdList></Reference></ReferenceList></PubmedData></PubmedArticle>`
)

func TestAnAbstractOfPubMed(t *testing.T) {
	asked, status, body := 0, 200, fmt.Sprintf(abstractSet, napPaper)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if asked++; r.URL.String() != "/efetch.fcgi?db=pubmed&id=18275549" {
			t.Error(r.URL)
		}
		w.WriteHeader(status)
		fmt.Fprint(w, body)
	}))
	defer server.Close()
	const page = "https://pubmed.ncbi.nlm.nih.gov/18275549/"
	const want = `# Naps, CO2 & memory

Lahl Olaf, The Nap Group

Journal of sleep research, 2008, 17(1), 3-10

Randomized Controlled Trial; Retracted Publication

https://doi.org/10.1111/naps

Full text: https://pmc.ncbi.nlm.nih.gov/articles/PMC102472/

## Abstract

**METHODS:** We asked 30 people < 40 for x^2 words.

**RESULTS:** Six minutes help 176 × 10^9/L and 10^-8 on the 1st day.`
	// The model gets the page for people, also for the data that it asked for itself.
	for _, address := range []string{page, "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=18275549&rettype=abstract&retmode=text"} {
		a := NewWebAccess(WebConfig{})
		a.pubMed, a.pause, asked = server.URL, 0, 0
		c := &Call{Context: t.Context(), Web: a}
		out, err := openURL.Run(c, []byte(`{"url":"`+address+`"}`))
		if err != nil || out["text"] != want || out["title"] != "Naps, CO2 & memory" || out["date"] != "2008-02-04" || out["url"] != page {
			t.Errorf("%s: %v %v\n%s", address, out, err, out["text"])
		}
		for _, cited := range []string{page, address} {
			if got, err := a.Quoted(t.Context(), cited, "We asked 30 people < 40 … six minutes help"); !got.Found || err != nil || asked != 1 {
				t.Error(cited, got, err, asked)
			}
		}
		if got, err := a.Quoted(t.Context(), page, "Seven minutes help"); got.Found || err != nil {
			t.Error(got, err)
		}
	}

	a := NewWebAccess(WebConfig{})
	a.pubMed, a.pause = server.URL, 0
	// A quote is also checked when nobody opened the page before.
	if got, err := a.Quoted(t.Context(), page, "Six minutes help"); !got.Found || got.Title != "Naps, CO2 & memory" || err != nil {
		t.Error(got, err)
	}
	body = fmt.Sprintf(abstractSet, "")
	if _, err := a.fetch(t.Context(), page); err != errNoWork {
		t.Error(err)
	}
	// Without the interface only the page for people is left, and never the raw data.
	status = 500
	var opened []string
	a.pages = &http.Client{Transport: mockTransport(func(r *http.Request) (*http.Response, error) {
		opened = append(opened, r.URL.String())
		return &http.Response{StatusCode: 203, Header: http.Header{}, Body: http.NoBody, Request: r}, nil
	})}
	if _, err := a.fetch(t.Context(), "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=18275549"); err == nil || strings.Join(opened, " ") != page {
		t.Error(opened, err)
	}
}

// PubMed also has chapters of books, and old papers with little about them.
func TestOtherEntriesOfPubMed(t *testing.T) {
	for _, one := range []struct{ entry, date, text string }{
		{`<PubmedBookArticle><BookDocument><PMID>20301425</PMID><Book><BookTitle book="gene">GeneReviews<sup>®</sup></BookTitle><PubDate><Year>1993</Year></PubDate><AuthorList Type="editors"><Author><LastName>Adam</LastName></Author></AuthorList></Book>
<ArticleTitle book="gene"><i>BRCA1</i> and cancer</ArticleTitle><AuthorList Type="authors"><Author><LastName>Pal</LastName><ForeName>Tuya</ForeName></Author></AuthorList>
<Abstract><AbstractText>The risk varies.</AbstractText></Abstract><ContributionDate><Year>1998</Year><Month>9</Month><Day>4</Day></ContributionDate></BookDocument></PubmedBookArticle>`,
			"1998-09-04", "# BRCA1 and cancer\n\nPal Tuya\n\nGeneReviews®, 1993\n\n## Abstract\n\nThe risk varies."},
		{`<PubmedArticle><MedlineCitation><Article><Journal><JournalIssue><Volume>13</Volume><PubDate><MedlineDate>1975 Jun-Jul</MedlineDate></PubDate></JournalIssue><Title>Lancet</Title></Journal><ArticleTitle>A letter.</ArticleTitle></Article></MedlineCitation></PubmedArticle>`,
			"1975", "# A letter\n\nLancet, 1975, 13\n\n## Abstract\n\nPubMed has no abstract of it."},
	} {
		page, err := readAbstract([]byte(fmt.Sprintf(abstractSet, one.entry)))
		if err != nil || page.date != one.date || page.text != one.text {
			t.Errorf("%q %v\n%s", page.date, err, page.text)
		}
	}
	if _, err := readAbstract([]byte(`<eFetchResult><ERROR>ID list is empty!</ERROR></eFetchResult>`)); err == nil {
		t.Error("an error of the interface was taken for a paper")
	}
}

func TestAddressesOfPubMed(t *testing.T) {
	const data = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"
	for address, want := range map[string]string{
		"https://pubmed.ncbi.nlm.nih.gov/18275549/":                      "https://pubmed.ncbi.nlm.nih.gov/18275549/",
		"http://pubmed.ncbi.nlm.nih.gov/18275549?dopt=Abstract":          "https://pubmed.ncbi.nlm.nih.gov/18275549/",
		"https://pubmed.ncbi.nlm.nih.gov/18275549#abstract":              "https://pubmed.ncbi.nlm.nih.gov/18275549/",
		"https://www.ncbi.nlm.nih.gov/pubmed/18275549":                   "https://pubmed.ncbi.nlm.nih.gov/18275549/",
		data + "efetch.fcgi?db=pubmed&id=18275549&retmode=xml":           "https://pubmed.ncbi.nlm.nih.gov/18275549/",
		data + "esummary.fcgi?id=18275549&db=PubMed":                     "https://pubmed.ncbi.nlm.nih.gov/18275549/",
		data + "efetch.fcgi?db=pmc&id=PMC6206141":                        "https://pmc.ncbi.nlm.nih.gov/articles/PMC6206141/",
		data + "efetch.fcgi?db=pmc&id=6206141":                           "https://pmc.ncbi.nlm.nih.gov/articles/PMC6206141/",
		"https://europepmc.org/article/PMC/PMC6206141":                   "https://pmc.ncbi.nlm.nih.gov/articles/PMC6206141/",
		"https://pubmed.ncbi.nlm.nih.gov/?term=naps":                     "",
		"https://pubmed.ncbi.nlm.nih.gov/18275549abc":                    "",
		"https://pubmed.example/18275549/":                               "",
		data + "efetch.fcgi?db=pubmed&id=18275549,31452104":              "",
		data + "efetch.fcgi?db=pubmed&id=18275549&id=31452104":           "",
		data + "efetch.fcgi?db=protein&id=18275549":                      "",
		data + "esearch.fcgi?db=pubmed&term=naps":                        "",
		data + "elink.fcgi?dbfrom=pubmed&db=pubmed&id=18275549":          "",
		"https://example.org/?to=" + data + "efetch.fcgi?db=pubmed&id=1": "",
	} {
		if entry, ok := pubMedAddress(address); entry.page != want || ok != (want != "") {
			t.Errorf("%s: %+v", address, entry)
		}
	}
}
