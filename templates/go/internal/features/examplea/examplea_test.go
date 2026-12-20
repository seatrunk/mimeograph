package examplea_test

import (
	"testing"

	"app/internal/features/examplea"
)

func TestDouble(t *testing.T) {
	t.Parallel()

	got := examplea.Double(4)
	if got != "double=8" {
		t.Fatalf("expected double=8, got %s", got)
	}
}
