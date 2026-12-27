package gemini

import (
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
}

// download saves the results of the last reply. One failed file does not stop the others.
func (g *Gemini) download(kinds []string, format, outputDir string, wait time.Duration, progress mcp.Progress) (saved []hub.Saved) {
	g.exclusive(func() {
		hub.RequireAbsolute(outputDir)
		g.authorize()
		// Videos and music can appear long after the text of the reply is done.
		end := time.Now().Add(wait)
		var targets []target
		var peeked time.Time
		for {
			if time.Since(peeked) >= g.timing.Peek {
				g.awake(func() { js.Sleep(g.timing.Poll) })
				peeked = time.Now()
			}
			for i, kind := range g.call("artifacts", nil).Strings() {
				if len(kinds) == 0 || slices.Contains(kinds, kind) {
					targets = append(targets, target{kind, i})
				}
			}
			if len(targets) > 0 || !time.Now().Before(end) {
				break
			}
			progress("Waiting for a result from Gemini")
			js.Sleep(g.timing.Poll)
		}
		if len(targets) == 0 {
			what := strings.Join(kinds, "/")
			if what == "" {
				what = "file"
			}
			js.Fail("No %s to download in the last response yet.", what)
		}
		hub.OutputDir(outputDir)
		for _, t := range targets {
			s := hub.Saved{Kind: t.kind}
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
	since := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	at := js.P{"index": t.index}
	viaMenu := t.kind == "video" && g.call("downloadMenu", nil).Truthy()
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
	js.Quiet(func() { near = g.call("downloadButtons", js.P{"index": t.index}).Strings() })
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
