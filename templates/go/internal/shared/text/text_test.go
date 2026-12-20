package text_test

import (
	"testing"

	"app/internal/shared/text"
)

func TestLabel(t *testing.T) {
	t.Parallel()

	got := text.Label("double", 8)
	if got != "double=8" {
		t.Fatalf("expected double=8, got %s", got)
	}
}
