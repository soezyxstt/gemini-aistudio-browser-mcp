package studio

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
)

type turn struct{ speaker, text, style string }

type speaker struct{ name, voice string }

// planSpeech merges consecutive turns of one speaker, because the page alternates between
// its two speakers by itself: odd blocks are Speaker 1, even blocks are Speaker 2.
func planSpeech(turns []turn, speakers []speaker) (blocks []turn, order []string) {
	unnamed := func(s speaker) bool { return s.name == "" }
	if len(speakers) > 1 && slices.ContainsFunc(speakers, unnamed) {
		js.Fail("With two speakers, each speaker needs a name.")
	}
	for _, t := range turns {
		if t.speaker == "" && len(speakers) > 0 {
			t.speaker = speakers[0].name
		}
		if n := len(blocks); n > 0 && blocks[n-1].speaker == t.speaker {
			if blocks[n-1].style != t.style {
				who := t.speaker
				if who == "" {
					who = "the same speaker"
				}
				js.Fail(`Two consecutive turns from "%s" use different styles. The page alternates speakers automatically, so use the same style or make separate calls.`, who)
			}
			blocks[n-1].text += "\n" + t.text
			continue
		}
		blocks = append(blocks, t)
		if !slices.Contains(order, t.speaker) {
			order = append(order, t.speaker)
		}
	}
	if len(order) > 2 {
		js.Fail("AI Studio supports at most two speakers.")
	}
	var missing []string
	for _, s := range speakers {
		if s.name != "" && !slices.Contains(order, s.name) {
			missing = append(missing, s.name)
		}
	}
	if len(missing) > 0 {
		js.Fail("Speakers without a turn: %s", strings.Join(missing, ", "))
	}
	for _, o := range order {
		if len(speakers) > 0 && !slices.ContainsFunc(speakers, func(s speaker) bool { return s.name == o }) {
			js.Fail(`Speaker "%s" is not in speakers.`, o)
		}
	}
	return blocks, order
}

func (s *Studio) openVoices(index int) js.V {
	s.call("voiceOpen", js.P{"index": index})
	return s.until("The voice panel did not open.", func() js.V {
		v := s.call("voices", nil)
		return when(v.T("open") && len(v.L("list")) > 0, v)
	}, 10*time.Second)
}

func (s *Studio) setVoice(index int, wanted string) {
	key := js.Norm(wanted)
	find := func(v js.V) js.V {
		for _, i := range v.L("list") {
			if js.Norm(i.S("name")) == key {
				return i.Get("name")
			}
		}
		return js.V{}
	}
	s.withPanel(nil, func() {
		v := s.openVoices(index)
		if js.Norm(v.S("current")) == key {
			return
		}
		name := find(v)
		if name.IsNull() {
			s.call("voiceSearch", js.P{"query": wanted})
			name = s.until(`Voice "`+wanted+`" does not exist for this model. Search with aistudio_list_voices.`,
				func() js.V { return find(s.call("voices", nil)) }, 6*time.Second)
		}
		s.call("voicePick", js.P{"name": name})
		s.untilOK(`Voice "`+wanted+`" was not applied.`, func() bool {
			return js.Norm(at(s.speechState().L("speakers"), index).S("voice")) == key
		})
	})
}

func at(list []js.V, i int) js.V {
	if i < len(list) {
		return list[i]
	}
	return js.V{}
}

func (s *Studio) speechState() js.V { return s.call("speechState", nil) }

func (s *Studio) startSpeech() js.V {
	s.call("speechStart", nil)
	return s.until("The speech editor did not open.", func() js.V {
		v := s.speechState()
		return when(len(v.L("blocks")) > 0, v)
	})
}

type speech struct {
	turns          []turn
	speakers       []speaker
	scene, context string
	model          string
	settings       *js.Obj
	wait           time.Duration
}

var (
	spokenTags = regexp.MustCompile(`<[^<>]*>|\[[^\[\]]*\]`)
	angleTags  = regexp.MustCompile(`(?i)<([a-z][a-z -]*)>`)
	squareTags = regexp.MustCompile(`(?i)\[([a-z][a-z -]*)\]`)
)

func (s *Studio) speak(q speech, progress mcp.Progress) (r reply) {
	s.exclusive(func() {
		started := time.Now()
		blocks, order := planSpeech(q.turns, q.speakers)
		voiceOf := func(name string) string {
			for _, x := range q.speakers {
				if x.name == name {
					return x.voice
				}
			}
			return ""
		}
		var notes []string
		applied, model := s.submit(request{area: "speech", model: q.model, newChat: true, settings: q.settings}, progress, func() {
			state := s.startSpeech()
			if !state.T("hasStyle") && slices.ContainsFunc(blocks, func(b turn) bool { return b.style != "" }) {
				js.Fail("This model has no Style field. Use scene or sample_context, or a gemini-3.8-* model.")
			}
			if q.scene != "" && !state.T("hasScene") {
				js.Fail("This model has no Scene field. Use style on each turn.")
			}
			if q.context != "" && !state.T("hasContext") {
				js.Fail("This model has no Sample Context field.")
			}
			notes = s.checkTags(blocks, state.S("tagMark"))

			for i := len(state.L("blocks")); i < len(blocks); i++ {
				s.call("blockAdd", nil)
				s.untilOK("The speech block was not added.", func() bool { return len(s.speechState().L("blocks")) == i+1 })
			}
			if q.scene != "" {
				s.call("sceneText", js.P{"field": "scene", "value": q.scene})
			}
			if q.context != "" {
				s.call("sceneText", js.P{"field": "context", "value": q.context})
			}
			for i, b := range blocks {
				if !s.call("blockText", js.P{"index": i, "value": b.text}).Truthy() {
					js.Fail("The text of block %d was not entered completely.", i+1)
				}
				if b.style != "" {
					s.setStyle(i, b.style)
				}
			}
			for i, name := range order {
				if voice := voiceOf(name); voice != "" {
					s.setVoice(i, voice)
				}
				if name != "" {
					s.call("speakerRename", js.P{"index": i, "value": name})
					s.untilOK(`Speaker name "`+name+`" was not applied.`, func() bool {
						return at(s.speechState().L("speakers"), i).S("name") == name
					})
				}
			}
		}, func(js.V) {
			now := s.speechState()
			shown, speakers := now.L("blocks"), now.L("speakers")
			ok := len(shown) == len(blocks) && len(speakers) == len(order)
			for i := 0; ok && i < len(blocks); i++ {
				ok = shown[i].S("text") == blocks[i].text && js.Norm(shown[i].S("style")) == js.Norm(blocks[i].style)
			}
			for i := 0; ok && i < len(order); i++ {
				voice := voiceOf(order[i])
				ok = voice == "" || js.Norm(voice) == js.Norm(speakers[i].Get("voice"))
			}
			if !ok {
				js.Fail("The speech editor content changed before Run; nothing was sent.")
			}
		})
		var spoken []string
		for _, b := range blocks {
			spoken = append(spoken, b.text)
		}
		s.speechChars = js.Len(strings.Join(strings.Fields(spokenTags.ReplaceAllString(strings.Join(spoken, " "), " ")), " "))
		used := s.speechState().L("speakers")
		r = s.wait(max(0, q.wait-time.Since(started)), progress)
		r.applied, r.model, r.speakers, r.notes = applied, model, used, notes
	})
	return r
}

func (s *Studio) setStyle(index int, value string) {
	s.call("styleOpen", js.P{"index": index})
	s.until("The Style menu did not open.", func() js.V { return s.call("styleReady", nil) })
	s.call("styleSet", js.P{"value": value})
	s.untilOK(fmt.Sprintf("The style of block %d was not applied.", index+1), func() bool {
		return js.Norm(at(s.speechState().L("blocks"), index).S("style")) == js.Norm(value)
	})
	s.until("The Style menu did not close.", func() js.V { return s.call("menuClose", nil) })
}

func (s *Studio) pageTags() []string {
	s.call("tagsOpen", nil)
	return s.until("The expression tag list did not appear.", func() js.V {
		v := s.call("tags", nil)
		return when(len(v.List()) > 0, v)
	}).Strings()
}

// checkTags adds a note about unknown tags. They are not refused, because free tags can work.
func (s *Studio) checkTags(blocks []turn, mark string) (notes []string) {
	var right, wrong []string
	for _, b := range blocks {
		for _, m := range angleTags.FindAllStringSubmatch(b.text, -1) {
			right = append(right, m[1])
		}
		for _, m := range squareTags.FindAllStringSubmatch(b.text, -1) {
			wrong = append(wrong, m[1])
		}
	}
	format := "<...>"
	if mark == "[" {
		format = "[...]"
		right, wrong = wrong, right
	}
	if len(wrong) > 0 {
		notes = append(notes, "This model uses "+format+" tags; tags in other brackets may be read aloud: "+strings.Join(wrong, ", "))
	}
	if len(right) > 0 {
		known := map[string]bool{}
		for _, t := range s.pageTags() {
			known[js.Norm(t)] = true
		}
		unknown := slices.DeleteFunc(right, func(t string) bool { return known[js.Norm(t)] })
		if len(unknown) > 0 {
			notes = append(notes, "These tags are not in the page's list, results are not guaranteed: "+strings.Join(unknown, ", "))
		}
	}
	return notes
}

type voiceSearch struct {
	model, query string
	filters      [][2]string // label on the page, wanted value
	limit        int
}

// voices reads the list of voices and tags from an empty Audio page.
func (s *Studio) voices(q voiceSearch) (result *js.Obj) {
	s.exclusive(func() {
		v := s.requireClean(true)
		id := defaultModel["speech"]
		if q.model != "" {
			id = s.resolveModel(q.model)
		} else if v.S("page") == "speech" {
			id = v.S("model")
		}
		if areaOf(id) != "speech" {
			js.Fail("%s is not a speech model.", id)
		}
		s.newPage("speech", id) // old searches and filters stick to the voice panel
		s.startSpeech()
		tags := s.pageTags()
		format := "<tag>"
		if s.speechState().S("tagMark") == "[" {
			format = "[tag]"
		}
		var found js.V
		s.withPanel(nil, func() { found = s.searchVoices(q) })

		var all []js.V
		for _, x := range found.L("list") {
			i := slices.IndexFunc(all, func(y js.V) bool { return y.S("name") == x.S("name") })
			if i < 0 {
				all = append(all, x)
			} else {
				all[i] = x
			}
		}
		if q.query != "" {
			var direct []js.V
			for _, x := range all {
				if strings.Contains(js.Norm(x.S("name")+x.S("note")), js.Norm(q.query)) {
					direct = append(direct, x)
				}
			}
			if len(direct) > 0 {
				all = direct
			}
		}
		shown := min(len(all), q.limit)
		result = js.NewObj("model", id, "shown", shown, "loaded", len(all), "voices", all[:shown], "tag_format", format, "tags", tags)
	})
	return result
}

func (s *Studio) searchVoices(q voiceSearch) js.V {
	first := s.openVoices(0)
	names := s.call("voiceFilters", nil).Strings()
	changed := false
	for _, f := range q.filters {
		name, value := f[0], f[1]
		if value == "" {
			continue
		}
		changed = true
		index := slices.IndexFunc(names, func(n string) bool { return js.Norm(n) == js.Norm(name) })
		if index < 0 {
			js.Fail(`Filter "%s" is not available for this model.`, name)
		}
		s.call("voiceFilterOpen", js.P{"index": index})
		items := s.until("Filter "+name+" did not open.", func() js.V {
			v := s.call("menuItems", nil)
			return when(len(v.List()) > 0, v)
		}).Strings()
		hit := slices.IndexFunc(items, func(i string) bool { return js.Norm(i) == js.Norm(value) })
		if hit < 0 {
			s.call("menuClose", nil)
			js.Fail(`%s "%s" not found. Options: %s`, name, value, strings.Join(items, ", "))
		}
		s.call("menuPick", js.P{"label": items[hit]})
		s.untilOK("The filter menu did not close.", func() bool { return len(s.call("menuItems", nil).List()) == 0 })
	}
	if q.query != "" && s.call("voiceSearch", js.P{"query": q.query}).Truthy() {
		changed = true
	}
	if !changed {
		return first
	}
	js.Sleep(3 * s.timing.Poll) // results load after a delay
	return s.call("voices", nil)
}
