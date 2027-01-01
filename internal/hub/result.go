package hub

import (
	"strings"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

// Saved is one downloaded result, or the reason why it could not be saved.
type Saved struct {
	Kind, Path, Err, Warning string
	Where                    string // place in the chat, if known
}

func AllFailed(saved []Saved) bool {
	for _, s := range saved {
		if s.Err == "" {
			return false
		}
	}
	return true
}

func ListSaved(saved []Saved) string {
	var lines []string
	for _, s := range saved {
		line := s.Kind + ": " + s.Path
		if s.Err != "" {
			line = s.Kind + ": FAILED - " + s.Err
		}
		if s.Where != "" {
			line += " | " + s.Where
		}
		if s.Warning != "" {
			line += "\nWARNING: " + s.Warning + ". Wait a moment, then call aistudio_download on the same tab; do not generate again"
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

// Messages formats the last messages of a chat.
func Messages(all []js.V, last int) (shown int, text string) {
	if len(all) > last {
		all = all[len(all)-last:]
	}
	var parts []string
	for _, m := range all {
		head := "[" + m.S("role") + "]"
		if note := m.S("note"); note != "" {
			head += " " + note
		}
		parts = append(parts, head+"\n"+m.S("text"))
	}
	return len(all), strings.Join(parts, "\n\n")
}
