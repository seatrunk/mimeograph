package exampleb

import "app/internal/features/examplea"

func DescribeDouble(value int) string {
	return "result " + examplea.Double(value)
}
