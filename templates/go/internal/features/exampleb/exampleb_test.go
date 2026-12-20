package exampleb_test

import (
	"testing"

	"app/internal/features/exampleb"
)

func TestDescribeDouble(t *testing.T) {
	t.Parallel()

	got := exampleb.DescribeDouble(3)
	if got != "result double=6" {
		t.Fatalf("expected result double=6, got %s", got)
	}
}
