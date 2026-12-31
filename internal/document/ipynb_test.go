package document_test

import (
	"strings"
	"testing"

	"folio/internal/document"
)

func notebookText(t *testing.T, notebook string) document.Document {
	t.Helper()
	doc, err := document.NewReader().Read(t.Context(), "a.ipynb", []byte(notebook))
	if err != nil {
		t.Fatal(err)
	}
	return doc
}

// The header of a table in pandas starts with the spaces over its first column.
func TestTheOutputOfACellKeepsItsColumns(t *testing.T) {
	const table = `    name  score\n0    Ada     99\n1    Bob     42`
	for _, output := range []string{
		`{"output_type":"execute_result","data":{"text/plain":"` + table + `"}}`,
		`{"output_type":"stream","name":"stdout","text":["\n","  \n","` + table + `\n\n"]}`,
	} {
		doc := notebookText(t, `{"nbformat":4,"cells":[{"cell_type":"code","source":"df","outputs":[`+output+`]}]}`)
		if want := "Output:\n```\n    name  score\n0    Ada     99\n1    Bob     42\n```"; !strings.HasSuffix(doc.Sections[0].Text, want) {
			t.Errorf("got\n%s\nwant\n%s", doc.Sections[0].Text, want)
		}
	}
}

// Other programs open these notebooks, too.
func TestANotebookWithSmallFaults(t *testing.T) {
	for _, notebook := range []string{
		`{"nbformat":4,"metadata":{"title":["Study"],"kernelspec":{"language":"python","name":null}},"cells":[{"cell_type":"code","execution_count":"1","source":"print(1)"}]}`,
		`{"nbformat":4,"metadata":{"kernelspec":{"language":"python","language":"python"}},"cells":[{"cell_type":"code","source":"print(1)"}]}`,
		`{"nbformat":4,"metadata":{"kernelspec":{"language":"python"}},"cells":[{"cell_type":"code","source":"print(1)","outputs":[{"output_type":"error","ename":"E","evalue":7,"traceback":[null]}]}]}`,
	} {
		if text := notebookText(t, notebook).Sections[0].Text; !strings.HasPrefix(text, "```python\nprint(1)\n```") {
			t.Errorf("%s\n%s", notebook, text)
		}
	}
	if text := notebookText(t, `{"nbformat":4,"cells":[{"cell_type":"markdown","source":["a \ud83d b"]},{"cell_type":"markdown","source":"c"}]}`).Sections[0].Text; text != "a \ufffd b" {
		t.Errorf("%q", text)
	}
}
