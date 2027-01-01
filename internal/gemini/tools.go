package gemini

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

const openTool = "open_gemini_browser_connection"

var media = map[string]struct{ tool, kind string }{
	"image": {"Create image", "image"},
	"video": {"Create video", "video"},
	"music": {"Create music", "audio"},
}

func seconds(v js.V) time.Duration { return time.Duration(v.Num() * float64(time.Second)) }

func format(r reply) mcp.Result {
	if r.status == "none" {
		return mcp.Text("There is no response in this chat yet.")
	}
	meta := []string{"status: " + r.status, "url: " + r.S("url")}
	if files := r.Get("artifacts").Strings(); len(files) > 0 {
		meta = append(meta, "files: "+strings.Join(files, ", ")+" (download with gemini_download)")
	}
	if r.S("mode") == "task" {
		meta = append(meta, "mode: task")
	}
	if r.T("taskStatus") {
		meta = append(meta, "task_status: "+js.String(r.Get("taskStatus")))
	}
	if r.status == "waiting_for_user" {
		meta = append(meta, "note: Gemini is waiting for the user to act in the tab: "+js.String(r.Get("waitingForUser")))
	}
	if r.status == "generating" {
		meta = append(meta, "note: the response is not finished; call gemini_get_response, do not resend the prompt")
		if !r.T("visible") {
			meta = append(meta, "note: the Gemini tab is hidden; showing it can help it finish")
		}
	}
	return mcp.Text(strings.Join(meta, "\n") + "\n\n" + r.S("text"))
}

func pretty(v any) mcp.Result { return mcp.Text(js.Pretty(v)) }

// Handlers returns the tools of one server.
func Handlers(c hub.Config, timing Timing, showTabs bool) map[string]mcp.Handler {
	access := hub.NewAccess()
	h := hub.New(c, func(ch *bridge.Channel) *Gemini { return newGemini(ch, access, timing, showTabs) })
	tab := func(a js.V) *Gemini { return h.Tab(a.S("tab")) }

	return map[string]mcp.Handler{
		openTool: func(a js.V, _ mcp.Progress) mcp.Result { return h.Open(openTool, a) },

		"gemini_status": func(js.V, mcp.Progress) mcp.Result {
			out := js.NewObj()
			h.Each(func(name string, g *Gemini, connected bool) {
				s := js.NewObj("connected", connected)
				if connected {
					s.Spread(g.Status().Obj())
				}
				out.Set(name, s)
			})
			return pretty(out)
		},

		"gemini_diagnose": func(js.V, mcp.Progress) mcp.Result {
			if note := h.VersionNote(); note != "" {
				return mcp.Error(note)
			}
			missing := hub.Missing(h.MainChannel())
			s := h.Main().Status()
			out := js.NewObj("ok", len(missing) == 0, "version", c.Version)
			for _, k := range []string{"account", "model", "mode"} {
				if s.Has(k) {
					out.Set(k, s.Get(k))
				}
			}
			return mcp.Result{Text: js.Pretty(out.Set("missing", missing)), IsError: len(missing) > 0}
		},

		"gemini_new_chat": func(a js.V, _ mcp.Progress) mcp.Result {
			g := tab(a)
			g.shown(g.newChat)
			return mcp.Text("ok")
		},

		"gemini_ask": func(a js.V, p mcp.Progress) mcp.Result {
			return format(tab(a).ask(a.S("prompt"), request{
				newChat: a.T("new_chat"), temporary: a.T("temporary"), mode: a.S("mode"), tool: a.S("tool"),
				files: a.Get("files").Strings(), notebooks: a.Get("notebooks").Strings(), mentions: a.Get("mentions").Strings(),
				options: a.Get("options").Obj(), wait: seconds(a.Get("wait_seconds")),
			}, p))
		},

		"gemini_list_capabilities": func(a js.V, _ mcp.Progress) mcp.Result {
			if tool := a.S("tool"); tool != "" {
				return pretty(h.Main().toolOptions(tool))
			}
			return pretty(h.Main().capabilities(a.S("query")))
		},

		"gemini_set_model": func(a js.V, _ mcp.Progress) mcp.Result {
			model, level := a.S("model"), a.S("thinking_level")
			if model == "" && level == "" {
				return mcp.Error("Set model or thinking_level.")
			}
			return mcp.Text("model: " + tab(a).setModel(model, level))
		},

		"gemini_usage": func(js.V, mcp.Progress) mcp.Result { return pretty(h.Main().usage()) },

		"gemini_set_mode": func(a js.V, _ mcp.Progress) mcp.Result {
			tab(a).setMode(a.S("mode"))
			return mcp.Text("mode: " + a.S("mode"))
		},

		"gemini_download": func(a js.V, p mcp.Progress) mcp.Result {
			what := selection{kinds: a.Get("kinds").Strings(), allReplies: a.T("all_replies")}
			if a.Has("reply") {
				what.reply = int(a.N("reply"))
			}
			if a.Has("position") {
				what.position = int(a.N("position"))
			}
			saved := tab(a).download(what, a.S("format"), a.S("output_dir"), seconds(a.Get("wait_seconds")), p)
			return mcp.Result{Text: hub.ListSaved(saved), IsError: hub.AllFailed(saved)}
		},

		"gemini_get_response": func(a js.V, p mcp.Progress) mcp.Result {
			return format(tab(a).getResponse(seconds(a.Get("wait_seconds")), p))
		},

		"gemini_generate_media": func(a js.V, p mcp.Progress) mcp.Result {
			wait := seconds(a.Get("wait_seconds"))
			end := time.Now().Add(wait)
			g, m := tab(a), media[a.S("kind")]
			r := g.ask(a.S("prompt"), request{
				newChat: true, tool: m.tool, options: a.Get("options").Obj(), files: a.Get("files").Strings(), wait: wait,
			}, p)
			var saved []hub.Saved
			if err := js.Try(func() {
				saved = g.download(selection{kinds: []string{m.kind}}, a.S("format"), a.S("output_dir"), max(0, time.Until(end)), p)
			}); err != nil {
				// Gemini usually explains why in its reply, for example a usage limit.
				return mcp.Error(fmt.Sprintf("%s\nstatus: %s\nurl: %s\n\n%s", err, r.status, r.S("url"), r.S("text")))
			}
			return mcp.Result{Text: hub.ListSaved(saved) + "\nurl: " + r.S("url"), IsError: hub.AllFailed(saved)}
		},

		"gemini_stop": func(a js.V, _ mcp.Progress) mcp.Result {
			if tab(a).stop() {
				return mcp.Text("stopped")
			}
			return mcp.Text("Nothing is running.")
		},

		"gemini_close_tab": func(a js.V, _ mcp.Progress) mcp.Result { return h.CloseTab(a.S("tab")) },

		"gemini_list_chats": func(a js.V, _ mcp.Progress) mcp.Result {
			if a.S("scope") == "history" {
				return pretty(h.Main().history(js.Trim(a.S("query"))))
			}
			ids := append([]string{}, access.Created().Keys()...)
			return pretty(h.MainChannel().Call("chatTitles", js.P{"ids": ids}))
		},

		"gemini_open_chat": func(a js.V, _ mcp.Progress) mcp.Result {
			return mcp.Text("opened: " + tab(a).openChat(a.S("chat")))
		},

		"gemini_read_chat": func(a js.V, _ mcp.Progress) mcp.Result {
			all, whole := tab(a).messages()
			shown, text := hub.Messages(all, int(a.N("last")))
			note := ""
			if !whole {
				note = "note: older messages could not all be loaded, so replies are not numbered\n"
			}
			return mcp.Text(fmt.Sprintf("messages: %d of %d loaded\n%s\n%s", shown, len(all), note, text))
		},
	}
}
