package document

import (
	"encoding/xml"
	"slices"
	"strconv"
	"strings"
)

const (
	maxDOCXTableCols  = 200
	maxDOCXTableCells = 100_000
)

func (s *docxState) readTable(dec *xml.Decoder, depth int) (docxBlock, error) {
	if depth > maxXMLDepth {
		return docxBlock{}, ErrTooLarge
	}
	var rows []docxRow
	if err := s.readTableRows(dec, depth, &rows); err != nil {
		return docxBlock{}, err
	}
	texts, looks := make([][]string, len(rows)), make([][]lookCell, len(rows))
	for i, row := range rows {
		texts[i], looks[i] = row.cells, row.looks
	}
	// The text of the cells counts already.
	if err := s.addBytes(tableMarks(texts)); err != nil {
		return docxBlock{}, err
	}
	block := docxBlock{text: formatMarkdownTable(texts)}
	if s.album != nil {
		block.look.html = tableHTML(looks)
	}
	return block, nil
}

type docxRow struct {
	cells []string
	looks []lookCell
	gone  bool // somebody deleted it, as a change that Word tracks
}

// add puts a cell at the end of a row. One that is wider than a column takes the place of several.
func (s *docxState) add(row *docxRow, text string, look lookCell) error {
	if len(row.cells) >= maxDOCXTableCols {
		return nil
	}
	for i := range min(look.span, maxDOCXTableCols-len(row.cells)) {
		if i > 0 {
			text = ""
		}
		row.cells = append(row.cells, text)
		s.tableCells++
	}
	row.looks = append(row.looks, look)
	if s.tableCells > maxDOCXTableCells {
		return ErrTooLarge
	}
	return nil
}

// aroundRows are elements that Word puts around rows and cells of a table: those of a form,
// of a list that repeats itself, and what somebody inserted.
var aroundRows = []string{"sdt", "sdtContent", "customXml", "ins"}

func (s *docxState) readTableRows(dec *xml.Decoder, depth int, rows *[]docxRow) error {
	if depth > maxXMLDepth {
		return ErrTooLarge
	}
	for {
		if err := s.ctx.Err(); err != nil {
			return err
		}
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch {
			case v.Name.Local == "tr":
				var row docxRow
				if err := s.readTableRow(dec, depth+1, &row); err != nil {
					return err
				}
				if len(row.cells) > 0 && !row.gone {
					*rows = append(*rows, row)
				}
			case slices.Contains(aroundRows, v.Name.Local):
				if err := s.readTableRows(dec, depth+1, rows); err != nil {
					return err
				}
			default:
				if err := skipElement(dec); err != nil {
					return err
				}
			}
		case xml.EndElement:
			return nil
		}
	}
}

func (s *docxState) readTableRow(dec *xml.Decoder, depth int, row *docxRow) error {
	if depth > maxXMLDepth {
		return ErrTooLarge
	}
	for {
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch {
			case v.Name.Local == "tc":
				cellText, look, err := s.readTableCell(dec, depth+1)
				if err != nil {
					return err
				}
				if err := s.add(row, cellText, look); err != nil {
					return err
				}
			case v.Name.Local == "trPr":
				before := 0
				err := readProperties(dec, func(name, value string) {
					switch name {
					case "gridBefore":
						before, _ = strconv.Atoi(value)
					case "del":
						row.gone = true
					}
				})
				if err != nil {
					return err
				}
				// The row begins further right, below another column.
				if before > 0 {
					if err := s.add(row, "", lookCell{span: before}); err != nil {
						return err
					}
				}
			case slices.Contains(aroundRows, v.Name.Local):
				if err := s.readTableRow(dec, depth+1, row); err != nil {
					return err
				}
			default:
				if err := skipElement(dec); err != nil {
					return err
				}
			}
		case xml.EndElement:
			return nil
		}
	}
}

func (s *docxState) readTableCell(dec *xml.Decoder, depth int) (string, lookCell, error) {
	look := lookCell{span: 1}
	var parts []string
	var looks []lookBlock
	add := func(blocks []docxBlock) {
		for _, b := range blocks {
			if t := strings.TrimSpace(b.text); t != "" {
				parts = append(parts, t)
			}
			looks = append(looks, b.look)
		}
	}
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", look, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "tcPr":
				err := readProperties(dec, func(name, value string) {
					if n, err := strconv.Atoi(value); err == nil && name == "gridSpan" && n > 1 {
						look.span = min(n, maxDOCXTableCols)
					}
				})
				if err != nil {
					return "", look, err
				}
			case "p":
				blocks, err := s.readParagraph(dec, depth+1)
				if err != nil {
					return "", look, err
				}
				add(blocks)
			case "tbl":
				// The text has a table in a cell as lines of it.
				sub, err := s.readTable(dec, depth+1)
				if err != nil {
					return "", look, err
				}
				add([]docxBlock{sub})
			case "sdt", "sdtContent":
				blocks, err := s.readContainerBlocks(dec, depth+1)
				if err != nil {
					return "", look, err
				}
				add(blocks)
			default:
				if err := skipElement(dec); err != nil {
					return "", look, err
				}
			}
		case xml.EndElement:
			// A cell with one line is no paragraph.
			if len(looks) == 1 && strings.HasPrefix(looks[0].html, "<p>") {
				looks[0].html = strings.TrimSuffix(strings.TrimPrefix(looks[0].html, "<p>"), "</p>")
			}
			look.html = htmlOf(looks)
			return strings.Join(parts, "\n"), look, nil
		}
	}
}
