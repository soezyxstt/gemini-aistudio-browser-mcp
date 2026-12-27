package studio

import (
	_ "embed"
	"fmt"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/bridge"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/hub"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
)

// Definition holds the instructions and tool schemas, generated from the Node server by
// scripts/tool-schemas.mjs.
//
//go:embed tools.json
var Definition []byte

const openTool = "open_aistudio_browser_connection"

func seconds(v js.V) time.Duration { return time.Duration(v.Num() * float64(time.Second)) }

func pretty(v any) mcp.Result { return mcp.Text(js.Pretty(v)) }

func format(r reply, saved []hub.Saved) mcp.Result {
	if r.status == "none" {
		return mcp.Text("There is no response in this tab yet.")
	}
	status, url := r.status, r.S("url")
	for _, s := range saved {
		if s.Warning != "" {
			status = "incomplete"
		}
	}
	if strings.HasSuffix(url, "/new_chat") {
		url += " (chat ID not available yet; see aistudio_list_chats)"
	}
	meta := []string{"status: " + status, "url: " + url}
	add := func(line string) { meta = append(meta, line) }
	if r.model != "" {
		add("model: " + r.model)
	}
	if r.applied.Len() > 0 {
		add("settings: " + js.JSON(r.applied))
	}
	if r.speakers != nil {
		var who []string
		for _, s := range r.speakers {
			who = append(who, js.String(s.Get("name"))+" = "+js.String(s.Get("voice")))
		}
		add("speakers: " + strings.Join(who, ", "))
	}
	if saved != nil {
		add(hub.ListSaved(saved))
	} else if files := r.Get("files").Strings(); len(files) > 0 {
		add("files: " + strings.Join(files, ", ") + " (download with aistudio_download)")
	}
	for _, n := range r.notes {
		add("note: " + n)
	}
	for _, n := range r.notices {
		add("note: page message: " + n)
	}
	switch r.status {
	case "needs_user":
		add(`note: AI Studio is showing a dialog that the user must handle in the tab: "` + js.String(r.Get("dialog")) + `"`)
	case "failed":
		add("note: the run stopped without a result, for example because of quota or a refusal. Check the tab; do not resend right away")
	case "probably_complete":
		if !r.T("visible") {
			add("note: the browser window is covered or minimized, so the content may be incomplete. Show the window, then call aistudio_get_response")
		}
	case "hidden":
		add("note: the result cannot be read because the browser window is minimized or covered. Ask the user to show it, then call aistudio_download or aistudio_get_response; do not resend")
	case "generating":
		add("note: not finished; call aistudio_get_response or aistudio_download, do not resend")
		if !r.T("visible") {
			add("note: the tab is hidden; showing it can help it finish")
		}
	}
	text := strings.Join(meta, "\n")
	if t := r.S("text"); t != "" {
		text += "\n\n" + t
	}
	return mcp.Result{Text: text, IsError: r.status == "failed" || (len(saved) > 0 && hub.AllFailed(saved))}
}

// Handlers returns the tools of one server.
func Handlers(c hub.Config, timing Timing, showTabs bool, voiceGuide string) map[string]mcp.Handler {
	access := hub.NewAccess()
	shared := &models{}
	h := hub.New(c, func(ch *bridge.Channel) *Studio { return newStudio(ch, access, shared, timing, showTabs) })
	tab := func(a js.V) *Studio { return h.Tab(a.S("tab")) }
	waitOf := func(a js.V) time.Duration { return seconds(a.Get("wait_seconds")) }

	// generate sends, waits and then saves the resulting file.
	generate := func(s *Studio, a js.V, kind string, p mcp.Progress, start func() reply) mcp.Result {
		end := time.Now().Add(waitOf(a))
		r := start()
		switch r.status {
		case "failed", "needs_user", "hidden":
			return format(r, nil)
		}
		var saved []hub.Saved
		if err := js.Try(func() {
			saved = s.download([]string{kind}, a.S("format"), a.S("output_dir"), max(0, time.Until(end)), p)
		}); err != nil {
			// The page usually explains why, for example a usage limit.
			r.notes = append(r.notes, err.Error())
		}
		return format(r, saved)
	}

	return map[string]mcp.Handler{
		openTool: func(a js.V, _ mcp.Progress) mcp.Result { return h.Open(openTool, a) },

		"aistudio_status": func(js.V, mcp.Progress) mcp.Result {
			out := js.NewObj()
			h.Each(func(name string, s *Studio, connected bool) {
				o := js.NewObj("connected", connected)
				if connected {
					o.Spread(s.Status().Obj())
					for _, internal := range []string{"pageId", "sentHere", "hasContent", "settled"} {
						o.Delete(internal)
					}
				}
				out.Set(name, o)
			})
			return pretty(out)
		},

		"aistudio_diagnose": func(a js.V, _ mcp.Progress) mcp.Result {
			if note := h.VersionNote(); note != "" {
				return mcp.Error(note)
			}
			ch := c.Bridge.Channel(a.S("tab"))
			s := ch.Call("status", nil)
			missing := hub.Missing(ch)
			out := js.NewObj("ok", len(missing) == 0, "version", c.Version)
			for _, k := range []string{"account", "page", "model", "dialog"} {
				if s.Has(k) {
					out.Set(k, s.Get(k))
				}
			}
			out.Set("missing", missing)
			if page := s.S("page"); page == "speech" || page == "music" {
				out.Set("audio", ch.Call("audioState", nil))
			}
			return mcp.Result{Text: js.Pretty(out), IsError: len(missing) > 0}
		},

		"aistudio_list_models": func(a js.V, _ mcp.Progress) mcp.Result { return pretty(tab(a).listModels(a.S("area"))) },

		"aistudio_set_model": func(a js.V, _ mcp.Progress) mcp.Result {
			return mcp.Text("model: " + tab(a).setModel(a.S("model")))
		},

		"aistudio_get_settings": func(a js.V, _ mcp.Progress) mcp.Result { return pretty(tab(a).settings(a.T("details"))) },

		"aistudio_set_settings": func(a js.V, _ mcp.Progress) mcp.Result {
			values := a.Get("settings").Obj()
			if values.Len() == 0 {
				return mcp.Error("Set at least one setting.")
			}
			return mcp.Text("settings: " + js.JSON(tab(a).setSettings(values)))
		},

		"aistudio_new_chat": func(a js.V, _ mcp.Progress) mcp.Result {
			s := tab(a).newChat(a.S("area"), a.S("model"))
			return mcp.Text("page: " + js.String(s.Get("page")) + "\nmodel: " + js.String(s.Get("model")))
		},

		"aistudio_ask": func(a js.V, p mcp.Progress) mcp.Result {
			return format(tab(a).ask(a.S("prompt"), request{
				area: "chat", model: a.S("model"), newChat: a.T("new_chat"), settings: a.Get("settings").Obj(),
				files: a.Get("files").Strings(), wait: waitOf(a),
			}, p), nil)
		},

		"aistudio_get_response": func(a js.V, p mcp.Progress) mcp.Result { return format(tab(a).getResponse(waitOf(a), p), nil) },

		"aistudio_stop": func(a js.V, _ mcp.Progress) mcp.Result {
			if tab(a).stop() {
				return mcp.Text("stopped")
			}
			return mcp.Text("Nothing is running.")
		},

		"aistudio_close_tab": func(a js.V, _ mcp.Progress) mcp.Result { return h.CloseTab(a.S("tab")) },

		"aistudio_generate_speech": func(a js.V, p mcp.Progress) mcp.Result {
			q := speech{
				scene: a.S("scene"), context: a.S("sample_context"), model: a.S("model"),
				settings: a.Get("settings").Obj(), wait: waitOf(a),
			}
			for _, t := range a.L("turns") {
				q.turns = append(q.turns, turn{t.S("speaker"), t.S("text"), t.S("style")})
			}
			for _, s := range a.L("speakers") {
				q.speakers = append(q.speakers, speaker{s.S("name"), s.S("voice")})
			}
			s := tab(a)
			return generate(s, a, "audio", p, func() reply { return s.speak(q, p) })
		},

		"aistudio_list_voices": func(a js.V, _ mcp.Progress) mcp.Result {
			return pretty(tab(a).voices(voiceSearch{
				model: a.S("model"), query: a.S("query"), limit: int(a.N("limit")),
				filters: [][2]string{
					{"Language", a.S("language")}, {"Gender", a.S("gender")}, {"Pitch", a.S("pitch")},
					{"Style", a.S("style")}, {"Use case", a.S("use_case")},
				},
			}))
		},

		"aistudio_voice_guide": func(a js.V, _ mcp.Progress) mcp.Result { return mcp.Text(guide(voiceGuide, a.S("topic"))) },

		"aistudio_generate_video": func(a js.V, p mcp.Progress) mcp.Result {
			settings := js.NewObj()
			for _, q := range [][2]string{
				{"Aspect ratio", "aspect_ratio"}, {"Video duration", "duration_seconds"}, {"Resolution", "resolution"}, {"Video task", "task"},
			} {
				if a.Has(q[1]) {
					settings.Set(q[0], a.Get(q[1]))
				}
			}
			settings.Spread(a.Get("settings").Obj())
			s := tab(a)
			return generate(s, a, "video", p, func() reply {
				return s.ask(a.S("prompt"), request{
					area: "video", model: a.S("model"), newChat: a.T("new_chat"), files: a.Get("files").Strings(), settings: settings, wait: waitOf(a),
				}, p)
			})
		},

		"aistudio_generate_music": func(a js.V, p mcp.Progress) mcp.Result {
			s := tab(a)
			return generate(s, a, "audio", p, func() reply {
				return s.ask(a.S("prompt"), request{
					area: "music", model: a.S("model"), newChat: true, files: a.Get("files").Strings(), wait: waitOf(a),
				}, p)
			})
		},

		"aistudio_download": func(a js.V, p mcp.Progress) mcp.Result {
			saved := tab(a).download(a.Get("kinds").Strings(), a.S("format"), a.S("output_dir"), waitOf(a), p)
			return mcp.Result{Text: hub.ListSaved(saved), IsError: hub.AllFailed(saved)}
		},

		"aistudio_list_chats": func(js.V, mcp.Progress) mcp.Result {
			// The ID of a new chat appears some seconds after the reply, so every tab is read again first.
			h.Each(func(_ string, s *Studio, connected bool) {
				if connected {
					js.Quiet(func() { s.Status() })
				}
			})
			out := []any{}
			for _, id := range access.Created().Keys() {
				out = append(out, js.NewObj("id", id, "title", access.Created().Get(id)))
			}
			return pretty(out)
		},

		"aistudio_open_chat": func(a js.V, _ mcp.Progress) mcp.Result {
			return mcp.Text("opened: " + tab(a).openChat(a.S("chat")))
		},

		"aistudio_read_chat": func(a js.V, _ mcp.Progress) mcp.Result {
			all := tab(a).messages()
			shown, text := hub.Messages(all, int(a.N("last")))
			return mcp.Text(fmt.Sprintf("messages: %d of %d\n\n%s", shown, len(all), text))
		},
	}
}
