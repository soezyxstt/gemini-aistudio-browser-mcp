package gemini

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/hub"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
)

type target struct {
	kind  string
	index int
	reply int // counted from the start of the chat; 0 is the latest reply
}

func (t target) at() js.P {
	p := js.P{"index": t.index}
	if t.reply > 0 {
		p["reply"] = t.reply
	}
	return p
}

// selection says which results to download. The zero value means all of the latest reply.
type selection struct {
	kinds           []string
	reply, position int // counted from 1; 0 is not set
	allReplies      bool
}

// targets finds the selected results. final means that waiting longer will not add any.
func (g *Gemini) targets(what selection) (found []target, final bool) {
	add := func(reply int, media []string) {
		for i, kind := range media {
			if (len(what.kinds) == 0 || slices.Contains(what.kinds, kind)) && (what.position == 0 || what.position == i+1) {
				found = append(found, target{kind, i, reply})
			}
		}
	}
	if what.reply == 0 && !what.allReplies {
		add(0, g.call("artifacts", nil).Strings())
		return found, false
	}
	n := 0
	for _, m := range g.call("messages", nil).List() {
		if m.S("role") != "gemini" {
			continue
		}
		n++
		if what.allReplies || what.reply == n {
			add(n, m.Get("media").Strings())
		}
	}
	if what.reply > n {
		js.Fail("Reply %d does not exist; this chat has %d.", what.reply, n)
	}
	return found, what.reply > 0 && what.reply < n
}

// download saves the selected results. One failed file does not stop the others.
func (g *Gemini) download(what selection, format, outputDir string, wait time.Duration, progress mcp.Progress) (saved []hub.Saved) {
	g.exclusive(func() {
		hub.RequireAbsolute(outputDir)
		if what.reply > 0 && what.allReplies {
			js.Fail("Set reply or all_replies, not both.")
		}
		g.authorize()
		// Replies are counted from the top, which is only right once the whole chat is loaded.
		if what.reply > 0 || what.allReplies {
			whole := false
			g.awake(func() { whole = g.loadAll() })
			if !whole {
				js.Fail("The chat is too long to load completely, so its replies cannot be numbered. Nothing was downloaded.")
			}
		}
		// Videos and music can appear long after the text of the reply is done.
		end := time.Now().Add(wait)
		var targets []target
		var peeked time.Time
		for {
			if time.Since(peeked) >= g.timing.Peek {
				g.awake(func() { js.Sleep(g.timing.Poll) })
				peeked = time.Now()
			}
			var final bool
			targets, final = g.targets(what)
			if len(targets) > 0 || final || !time.Now().Before(end) {
				break
			}
			progress("Waiting for a result from Gemini")
			js.Sleep(g.timing.Poll)
		}
		if len(targets) == 0 {
			kinds, position, where := strings.Join(what.kinds, "/"), "", "the last response"
			if kinds == "" {
				kinds = "file"
			}
			if what.position > 0 {
				position = fmt.Sprintf("at position %d ", what.position)
			}
			if what.reply > 0 {
				where = fmt.Sprintf("reply %d", what.reply)
			} else if what.allReplies {
				where = "this chat"
			}
			js.Fail("No %s to download %sin %s yet.", kinds, position, where)
		}
		hub.OutputDir(outputDir)
		for _, t := range targets {
			where := "latest reply"
			if t.reply > 0 {
				where = fmt.Sprintf("reply %d", t.reply)
			}
			s := hub.Saved{Kind: t.kind, Where: fmt.Sprintf("%s, position %d", where, t.index+1)}
			if err := js.Try(func() {
				downloads.Run(func() {
					g.awake(func() { s.Path = g.downloadOne(t, format, progress) })
				})
				s.Path = hub.MoveInto(s.Path, outputDir)
			}); err != nil {
				s.Err = err.Error()
			}
			js.Quiet(func() { g.call("menuClose", nil) })
			saved = append(saved, s)
		}
	})
	return saved
}

func (g *Gemini) downloadOne(t target, format string, progress mcp.Progress) string {
	since := hub.Since()
	at := t.at()
	viaMenu := t.kind == "video" && g.call("downloadMenu", at).Truthy()
	start := js.V{X: js.NewObj("action", "clicked")}
	if !viaMenu {
		start = g.call("downloadStart", at)
	}
	if start.S("action") == "opened" {
		start = g.until(10*time.Second, "The Canvas panel did not open.", func() js.V {
			js.Sleep(g.timing.Poll)
			s := g.call("downloadStart", at)
			return when(s.S("action") != "opened", s)
		})
	}

	var options []string
	var found js.V
	switch start.S("action") {
	case "none":
		js.Fail("Download button for %s not found.", t.kind)
	case "url":
		found = g.call("downloadUrl", js.P{"url": start.S("url")})
	default:
		fallbackAt := time.Now().Add(g.timing.DownloadStart / 4)
		found = js.Poll(g.timing.DownloadStart, g.step, func() js.V {
			if f := g.call("downloadFind", js.P{"since": since}); f.Truthy() {
				return f
			}
			pick := js.P{"format": js.Or(format)}
			if viaMenu {
				pick = nil
			}
			r := g.call("downloadPick", pick)
			if o := r.Get("options").Strings(); len(o) > 0 {
				options = o
			}
			if r.T("clicked") {
				viaMenu = false
			}
			// The reply's menu has no download command: try the button on the video itself.
			if viaMenu && !time.Now().Before(fallbackAt) {
				viaMenu = false
				js.Quiet(func() { g.call("menuClose", nil) })
				if next := g.call("downloadStart", at); next.S("action") == "url" {
					return g.call("downloadUrl", js.P{"url": next.S("url")})
				}
			}
			return js.V{}
		})
	}
	if !found.Truthy() {
		g.downloadMissed(t, since, options)
	}

	done := g.until(5*time.Minute, "The "+t.kind+` download has not finished. Check chrome://downloads, including any "Save as" dialog.`, func() js.V {
		s := g.call("downloadState", js.P{"id": found.Get("id")})
		if s.S("state") == "interrupted" {
			js.Fail("The %s download failed: %s", t.kind, js.String(s.Get("error")))
		}
		if s.T("blocked") {
			js.Fail("Chrome blocked this file. Review it yourself in chrome://downloads.")
		}
		progress(t.kind + ": " + js.String(s.Get("received")) + " bytes")
		return when(s.S("state") == "complete", s)
	})
	return done.S("filename")
}

// downloadMissed explains what the page and browser showed when no download started.
func (g *Gemini) downloadMissed(t target, since string, options []string) {
	var seen, near []string
	js.Quiet(func() { seen = g.call("downloadSeen", js.P{"since": since}).Strings() })
	js.Quiet(func() { near = g.call("downloadButtons", t.at()).Strings() })
	menu := ""
	if len(options) > 0 {
		menu = " Menu options: " + strings.Join(options, ", ") + "."
	}
	js.Fail("The %s download did not start.%s Check whether Chrome is asking for permission to download multiple files. New downloads seen: %s. Elements and buttons in the result: %s.",
		t.kind, menu, orNone(seen), orNone(near))
}

func orNone(names []string) string {
	if len(names) == 0 {
		return "none"
	}
	return strings.Join(names, ", ")
}
