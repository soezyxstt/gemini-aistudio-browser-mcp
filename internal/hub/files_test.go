package hub

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

func write(t *testing.T, path, text string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestCheckFiles(t *testing.T) {
	dir := t.TempDir()
	ok := write(t, filepath.Join(dir, "in", "a.txt"), "x")
	cases := map[string]string{
		"a.txt":                               "must be absolute",
		filepath.Join(dir, "none"):            "not found",
		dir:                                   "Not a file",
		write(t, filepath.Join(dir, "e"), ""): "is empty",
	}
	for _, name := range []string{".env", ".env.local", ".ENV", "id_rsa", "x.PEM", ".ssh/config", "credentials.json", ".npmrc"} {
		cases[write(t, filepath.Join(dir, name), "x")] = "credentials"
	}
	for _, name := range []string{".env.example", "env.txt", "keys.md"} {
		cases[write(t, filepath.Join(dir, "fine", name), "x")] = ""
	}
	link := filepath.Join(dir, "link.txt")
	if os.Symlink(filepath.Join(dir, "id_rsa"), link) == nil { // needs a privilege on Windows
		cases[link] = "credentials"
	}
	for file, want := range cases {
		err := js.Try(func() { CheckFiles([]string{file}, "TEST_ROOTS") })
		if (want == "") != (err == nil) || err != nil && !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v, want %q", file, err, want)
		}
	}
	t.Setenv("TEST_ROOTS", filepath.Join(dir, "in"))
	if err := js.Try(func() { CheckFiles([]string{ok}, "TEST_ROOTS") }); err != nil {
		t.Error(err)
	}
	if err := js.Try(func() { CheckFiles([]string{filepath.Join(dir, "fine", "keys.md")}, "TEST_ROOTS") }); err == nil {
		t.Error("a file outside the roots was accepted")
	}
}

func TestMoveIntoNeverOverwrites(t *testing.T) {
	dir := t.TempDir()
	out := filepath.Join(dir, "out")
	write(t, filepath.Join(out, "a.txt"), "old")
	js.Enter(func() {
		got := MoveInto(write(t, filepath.Join(dir, "a.txt"), "new"), out)
		if got != filepath.Join(out, "a (1).txt") {
			t.Errorf("got %s", got)
		}
	})
	if b, _ := os.ReadFile(filepath.Join(out, "a.txt")); string(b) != "old" {
		t.Error("the existing file was overwritten")
	}
	if _, err := os.Stat(filepath.Join(dir, "a.txt")); err == nil {
		t.Error("the original is still there")
	}
}
