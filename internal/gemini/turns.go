package gemini

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

// chat holds all messages of the open chat. They are numbered when the whole chat is loaded.
type chat struct {
	messages   []js.V
	whole      bool
	title, url string
}

// squeeze turns every run of white space into one space.
func squeeze(s string) string {
	var b strings.Builder
	space := false
	for _, r := range s {
		if r == 0xFEFF || (unicode.IsSpace(r) && r != 0x85) {
			if !space {
				b.WriteByte(' ')
			}
			space = true
			continue
		}
		space = false
		b.WriteRune(r)
	}
	return b.String()
}

// pick selects "12" or "12-15", counted from the start of the chat.
func pick(all []js.V, turns string) []js.V {
	a, b, ranged := strings.Cut(turns, "-")
	from, _ := strconv.Atoi(a)
	to := from
	if ranged {
		to, _ = strconv.Atoi(b)
	}
	if from < 1 || to < from {
		js.Fail(`Turns "%s" is not a valid range.`, turns)
	}
	if from > len(all) {
		js.Fail("Turn %d does not exist; this chat has %d.", from, len(all))
	}
	return all[from-1 : min(to, len(all))]
}

func label(m js.V, turn bool) string {
	head := "[" + m.S("role") + "]"
	if turn && m.T("turn") {
		head += fmt.Sprintf(" turn %v", m.N("turn"))
		if m.T("reply") {
			head += " |"
		}
	}
	if m.T("reply") {
		head += fmt.Sprintf(" reply %v", m.N("reply"))
	}
	return head
}

// heading shows the place of a message. Without turn it looks as in older versions.
func heading(m js.V, turn bool) string {
	head := label(m, turn)
	if list := mediaList(m, false); list != "" {
		if m.T("reply") {
			head += " |"
		}
		head += " media: " + list
	}
	return head
}

func mediaList(m js.V, withCaptions bool) string {
	var list []string
	captions := m.L("captions")
	for i, kind := range m.Get("media").Strings() {
		s := fmt.Sprintf("%d %s", i+1, kind)
		if withCaptions && i < len(captions) && captions[i].Truthy() {
			s += " (" + captions[i].Str() + ")"
		}
		list = append(list, s)
	}
	return strings.Join(list, ", ")
}

const (
	around   = 80 // characters on each side of a match
	perTurn  = 3
	maxTurns = 30
)

// search returns short snippets around each match, ignoring case.
func search(all []js.V, query string) string {
	re := regexp.MustCompile("(?i)" + regexp.QuoteMeta(squeeze(js.Trim(query))))
	total := 0
	var found []string
	for _, m := range all {
		text := squeeze(m.S("text"))
		hits := re.FindAllStringIndex(text, -1)
		if len(hits) == 0 {
			continue
		}
		total += len(hits)
		lines := []string{label(m, true)}
		for _, h := range hits[:min(perTurn, len(hits))] {
			before, after := []rune(text[:h[0]]), []rune(text[h[1]:])
			left, right := "", ""
			if len(before) > around {
				left, before = "…", before[len(before)-around:]
			}
			if len(after) > around {
				right, after = "…", after[:around]
			}
			lines = append(lines, "  "+left+string(before)+text[h[0]:h[1]]+string(after)+right)
		}
		if len(hits) > perTurn {
			lines = append(lines, fmt.Sprintf("  (%d more in this turn)", len(hits)-perTurn))
		}
		found = append(found, strings.Join(lines, "\n"))
	}
	more := ""
	if len(found) > maxTurns {
		more = fmt.Sprintf("\nnote: only the first %d turns are shown; narrow it with turns\n", maxTurns)
	}
	return js.Trim(fmt.Sprintf("matches: %d in %d of %d turns\n%s\n%s", total, len(found), len(all), more,
		strings.Join(found[:min(maxTurns, len(found))], "\n\n")))
}

// read formats the last messages, a range of them, or the matches of a search.
func (g *Gemini) read(last int, turns, query string) string {
	c := g.messages()
	if turns != "" && !c.whole {
		js.Fail("The chat is too long to load completely, so its turns cannot be numbered. Use last or search.")
	}
	note := ""
	if !c.whole {
		note = "note: older messages could not all be loaded, so replies are not numbered\n"
	}
	chosen := c.messages
	if turns != "" {
		chosen = pick(chosen, turns)
	}
	if query != "" {
		return note + search(chosen, query)
	}
	if turns == "" {
		chosen = chosen[max(0, len(chosen)-last):]
	}
	var parts []string
	for _, m := range chosen {
		parts = append(parts, heading(m, turns != "")+"\n"+m.S("text"))
	}
	return fmt.Sprintf("messages: %d of %d loaded\n%s\n%s", len(chosen), len(c.messages), note, strings.Join(parts, "\n\n"))
}

var markdownFile = regexp.MustCompile(`(?i)\.(md|markdown)$`)

func failExists(file string) {
	js.Fail("%s already exists. Choose another path; nothing was overwritten.", file)
}

const listed = 200

// export writes the whole chat and returns only a summary and the list of turns.
func (g *Gemini) export(file string) string {
	if !filepath.IsAbs(file) {
		js.Fail("path must be absolute.")
	}
	if !markdownFile.MatchString(file) {
		js.Fail("path must end in .md.")
	}
	if _, err := os.Stat(file); err == nil {
		failExists(file)
	}
	c := g.messages()
	if len(c.messages) == 0 {
		js.Fail("There are no messages in this chat.")
	}
	const partial = "Older messages could not all be loaded, so this export is incomplete."
	turns := "turns"
	if len(c.messages) == 1 {
		turns = "turn"
	}
	parts := []string{
		"# " + c.title,
		fmt.Sprintf("Exported from Gemini on %s. %d %s. %s", time.Now().UTC().Format(time.DateOnly), len(c.messages), turns, c.url),
	}
	if !c.whole {
		parts = append(parts, partial)
	}
	media := 0
	var list []string
	for i, m := range c.messages {
		who, reply, files := "Gemini", "", ""
		if m.S("role") == "user" {
			who = "user"
		}
		if m.T("reply") {
			reply = fmt.Sprintf(", reply %v", m.N("reply"))
		}
		parts = append(parts, fmt.Sprintf("## Turn %d: %s%s", i+1, who, reply))
		if n := len(m.L("media")); n > 0 {
			media += n
			files = fmt.Sprintf(", %d media", n)
			parts = append(parts, "Media: "+mediaList(m, true))
		}
		if text := m.S("text"); text != "" {
			parts = append(parts, text)
		}
		short := js.Trim(squeeze(m.S("text")))
		if cut := first(short, 60); cut != short {
			short = cut + "…"
		}
		if i < listed {
			list = append(list, fmt.Sprintf("%d %s%s%s: %s", i+1, m.S("role"), reply, files, short))
		}
	}
	if n := len(c.messages) - listed; n > 0 {
		list = append(list, fmt.Sprintf("(%d more turns in the file)", n))
	}
	text := strings.Join(parts, "\n\n") + "\n"
	js.Must(os.MkdirAll(filepath.Dir(file), 0o777))
	out, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if errors.Is(err, fs.ErrExist) {
		failExists(file)
	}
	js.Must(err)
	_, err = out.WriteString(text)
	js.Must(errors.Join(err, out.Close()))
	head := []string{
		"saved: " + file,
		"chat: " + c.title,
		fmt.Sprintf("turns: %d, characters: %d, media: %d", len(c.messages), utf8.RuneCountInString(text), media),
	}
	if !c.whole {
		head = append(head, "WARNING: "+partial)
	}
	return strings.Join(append(append(head, ""), list...), "\n")
}
