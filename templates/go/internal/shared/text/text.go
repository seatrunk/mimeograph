package text

import "strconv"

func Label(name string, value int) string {
	return name + "=" + strconv.Itoa(value)
}
