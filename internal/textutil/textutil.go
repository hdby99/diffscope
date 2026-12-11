// Package textutil holds small helpers for turning raw file bytes into text
// the viewer can show.
package textutil

import (
	"bytes"
	"strings"
	"unicode/utf8"
)

// sniffLen is how many leading bytes we inspect to guess if a file is binary.
const sniffLen = 8000

// IsBinary guesses whether data is a binary file (image, executable, ...).
// It uses the same trick as git: text files practically never contain a zero
// byte, binary files almost always do.
func IsBinary(data []byte) bool {
	if len(data) > sniffLen {
		data = data[:sniffLen]
	}
	return bytes.IndexByte(data, 0) >= 0
}

// Decode turns bytes into a string. Valid UTF-8 (which includes plain ASCII)
// is used as-is. Anything else is treated as Latin-1, where every byte maps to
// one character, so the file still opens instead of failing. ok is false in
// that case so the UI can show a warning.
func Decode(data []byte) (text string, ok bool) {
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF}) // UTF-8 byte-order mark
	if utf8.Valid(data) {
		return string(data), true
	}
	var b strings.Builder
	b.Grow(len(data))
	for _, c := range data {
		b.WriteRune(rune(c))
	}
	return b.String(), false
}

// EOL reports the line-ending style: "CRLF" (Windows) or "LF" (Mac/Linux).
func EOL(text string) string {
	if i := strings.IndexByte(text, '\n'); i > 0 && text[i-1] == '\r' {
		return "CRLF"
	}
	return "LF"
}

// TruncateAtLine cuts text to at most max bytes, ending on a whole line so the
// viewer never shows half a line.
func TruncateAtLine(data []byte, max int) []byte {
	if len(data) <= max {
		return data
	}
	cut := data[:max]
	if i := bytes.LastIndexByte(cut, '\n'); i > 0 {
		cut = cut[:i+1]
	}
	return cut
}
