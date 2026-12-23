package ai

import (
	"strings"
	"testing"
)

func TestLongAttachmentRetrieval(t *testing.T) {
	text := "# First\r\n" + strings.Repeat("\U0001f680", 4000) + strings.Repeat("\r\nhello ", 1500) + "\r\n## Endangered\r\nLast section"
	parts, omitted := retrieve("Example.md", text, "Which are endangered?", 2048)
	if !omitted || len(parts) == 0 || !strings.Contains(parts[len(parts)-1].Text, "Last section") {
		t.Fatalf("lost relevant heading: %v, %d sections", omitted, len(parts))
	}
}
