package gemini

import (
	_ "embed"
	"fmt"
	"strconv"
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

// mismatch explains what to do when the extension and this server differ. The steps depend
// on which of them is behind.
func mismatch(extension, server string) string {
	head := fmt.Sprintf("WARNING: Extension version %s, server version %s. Tools may fail or give wrong results until they match.", extension, server)
	if newer(extension, server) {
		return head + " The server is older: ask the user to restart this agent session, so that the new server starts."
	}
	return head + " The extension is older; ask the user to do this:\n" +
		"1. Open chrome://extensions in the browser profile that is signed in to Gemini.\n" +
		`2. On the card "Gemini Browser MCP Bridge", click the round reload arrow. The card must then show version ` + server + "; " +
		"if it does not, the extension was loaded from another folder: update that folder, or remove the card and use Load unpacked on this version's extension folder.\n" +
		"3. Close the Gemini tabs that this server opened.\n" +
		"Then call open_gemini_browser_connection again."
}

func newer(a, b string) bool {
	x, y := strings.Split(a, "."), strings.Split(b, ".")
	for i := range min(len(x), len(y)) {
		if x[i] == y[i] {
			continue
		}
		m, bad := strconv.Atoi(x[i])
		n, _ := strconv.Atoi(y[i])
		return bad == nil && m > n
	}
	return false
}

func pretty(v any) mcp.Result { return mcp.Text(js.Pretty(v)) }

// Handlers returns the tools of one server.
func Handlers(c hub.Config, timing Timing, showTabs bool) map[string]mcp.Handler {
	access := hub.NewAccess()
	store := &jobs{live: map[string]*job{}}
	c.Mismatch = func(extension string) string { return mismatch(extension, c.Version) }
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
			return downloadTool(store, func() *Gemini { return tab(a) }, a, p)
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
			var out outcome
			if err := js.Try(func() {
				out = g.download(selection{
					kinds: []string{m.kind}, format: a.S("format"), outputDir: a.S("output_dir"), wait: max(0, time.Until(end)), newChat: true,
				}, p)
			}); err != nil {
				// Gemini usually explains why in its reply, for example a usage limit.
				return mcp.Error(fmt.Sprintf("%s\nstatus: %s\nurl: %s\n\n%s", err, r.status, r.S("url"), r.S("text")))
			}
			return out.result("\nurl: " + r.S("url"))
		},

		"gemini_stop": func(a js.V, _ mcp.Progress) mcp.Result {
			return mcp.Text(tab(a).stop())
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
			return mcp.Text(tab(a).read(int(a.N("last")), a.S("turns"), a.S("search")))
		},

		"gemini_export_chat": func(a js.V, _ mcp.Progress) mcp.Result {
			return mcp.Text(tab(a).export(a.S("path")))
		},
	}
}
