package main

import (
	"fmt"
	"os"

	"app/internal/features/exampleb"
)

func main() {
	const sample = 21

	output := exampleb.DescribeDouble(sample)

	_, err := fmt.Fprintln(os.Stdout, output)
	if err != nil {
		panic(err)
	}
}
