package ai

const layoutProperties = `"fullWidth":{"type":"boolean","description":"Fill the usable page width, preserving the natural aspect ratio for pictures."},
  "width":{"type":"integer","minimum":48,"maximum":8192},
  "height":{"type":"integer","minimum":32,"maximum":8192},
  "widthScale":{"type":"number","minimum":0.1,"maximum":10},
  "heightScale":{"type":"number","minimum":0.1,"maximum":10},
  "reset":{"type":"boolean"}`

func (l BlockLayout) valid() bool {
	if l.Width != 0 && (l.Width < 48 || l.Width > 8192) || l.Height != 0 && (l.Height < 32 || l.Height > 8192) || len(l.ColumnWidths) > 256 || (l.EqualColumns && len(l.ColumnWidths) > 0) {
		return false
	}
	if l.FullWidth && (l.Width != 0 || l.WidthScale != 0) || (l.Width != 0 && l.WidthScale != 0) || (l.Height != 0 && l.HeightScale != 0) {
		return false
	}
	for _, scale := range []float64{l.WidthScale, l.HeightScale} {
		if scale != 0 && (scale < 0.1 || scale > 10) {
			return false
		}
	}
	for _, n := range l.ColumnWidths {
		if n < 64 || n > 4096 {
			return false
		}
	}
	changed := l.FullWidth || l.Width != 0 || l.Height != 0 || l.WidthScale != 0 || l.HeightScale != 0 || l.EqualColumns || len(l.ColumnWidths) > 0
	return changed != l.Reset
}
