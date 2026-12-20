package examplea

import "app/internal/shared/text"

const factor = 2

func Double(value int) string {
	return text.Label("double", doubler(value))
}

func doubler(value int) int {
	return value * factor
}
