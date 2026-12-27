package studio

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

func TestPlanSpeech(t *testing.T) {
	blocks, order := planSpeech([]turn{{"a", "1", ""}, {"a", "2", ""}, {"b", "3", "calm"}}, []speaker{{"a", "Kore"}, {"b", ""}})
	if !slices.Equal(blocks, []turn{{"a", "1\n2", ""}, {"b", "3", "calm"}}) || !slices.Equal(order, []string{"a", "b"}) {
		t.Errorf("got %v %v", blocks, order)
	}
	for want, c := range map[string]struct {
		turns    []turn
		speakers []speaker
	}{
		"two speakers":     {[]turn{{"a", "1", ""}, {"b", "2", ""}, {"c", "3", ""}}, nil},
		"different styles": {[]turn{{"a", "1", "x"}, {"a", "2", ""}}, nil},
		"without a turn":   {[]turn{{"z", "1", ""}}, []speaker{{"a", ""}}},
		"needs a name":     {[]turn{{"a", "1", ""}}, []speaker{{"a", ""}, {"", "Kore"}}},
		"not in speakers":  {[]turn{{"a", "1", ""}, {"b", "2", ""}}, []speaker{{"a", ""}}},
	} {
		if err := js.Try(func() { planSpeech(c.turns, c.speakers) }); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v", want, err)
		}
	}
}

func TestAudioInfo(t *testing.T) {
	const rate = 24000
	wav := append([]byte("RIFF____WAVEfmt "), make([]byte, 20)...)
	binary.LittleEndian.PutUint32(wav[16:], 16)
	binary.LittleEndian.PutUint32(wav[24:], rate)
	binary.LittleEndian.PutUint32(wav[28:], rate*4) // wrong on purpose, as AI Studio writes it
	binary.LittleEndian.PutUint16(wav[32:], 2)
	wav = append(wav, "data\xff\xff\xff\x7f"...) // claims more than there is
	wav = append(wav, make([]byte, rate*2*2)...)
	file := filepath.Join(t.TempDir(), "a.wav")
	for _, c := range []struct {
		data    []byte
		seconds float64
		timed   bool
	}{{wav, 2, true}, {wav[:20], 0, true}, {[]byte("ID3 not a wav file"), 0, false}, {[]byte("RI"), 0, false}} {
		if err := os.WriteFile(file, c.data, 0o600); err != nil {
			t.Fatal(err)
		}
		a, err := audioInfo(file)
		if err != nil || a.size != len(c.data) || a.seconds != c.seconds || a.timed != c.timed {
			t.Errorf("got %+v %v, want %v %v", a, err, c.seconds, c.timed)
		}
	}
}

func TestGuide(t *testing.T) {
	doc := "intro\n\n## a\nfirst\n\n## b\nsecond\n"
	if got := guide(doc, "b"); got != "intro\n\n## b\nsecond" {
		t.Errorf("got %q", got)
	}
}
