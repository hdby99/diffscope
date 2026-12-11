package textutil

import "testing"

func TestIsBinary(t *testing.T) {
	if IsBinary([]byte("package main\n")) {
		t.Fatal("text detected as binary")
	}
	if !IsBinary([]byte{0x89, 'P', 'N', 'G', 0, 0}) {
		t.Fatal("binary not detected")
	}
}

func TestDecode(t *testing.T) {
	if s, ok := Decode([]byte("héllo")); !ok || s != "héllo" {
		t.Fatalf("utf8: %q %v", s, ok)
	}
	if s, ok := Decode([]byte{'c', 'a', 'f', 0xE9}); ok || s != "café" {
		t.Fatalf("latin1: %q %v", s, ok)
	}
	if s, _ := Decode([]byte("\xEF\xBB\xBFhi")); s != "hi" {
		t.Fatalf("bom: %q", s)
	}
}

func TestEOLAndTruncate(t *testing.T) {
	if EOL("a\r\nb") != "CRLF" || EOL("a\nb") != "LF" {
		t.Fatal("eol")
	}
	if got := string(TruncateAtLine([]byte("one\ntwo\nthree\n"), 10)); got != "one\ntwo\n" {
		t.Fatalf("truncate: %q", got)
	}
}
