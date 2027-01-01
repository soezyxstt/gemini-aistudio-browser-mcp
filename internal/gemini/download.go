package gemini

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/hub"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
)

// item is one result in the chat and what became of it.
type item struct {
	kind     string
	reply    int // counted from the start of the chat; 0 is the latest reply
	position int // in the reply, counted from 1
	caption  string
	latest   bool // the caller asked for the latest reply

	state              string // in a job: waiting, saved or failed
	path, err, warning string
}

func (i *item) at() js.P {
	p := js.P{"index": i.position - 1}
	if i.reply > 0 {
		p["reply"] = i.reply
	}
	return p
}

func (i *item) line() string {
	where := "latest reply"
	if i.reply > 0 && !i.latest {
		where = fmt.Sprintf("reply %d", i.reply)
	}
	what := i.path
	if i.err != "" {
		what = "FAILED - " + i.err
	}
	line := fmt.Sprintf("%s: %s | %s, position %d", i.kind, what, where, i.position)
	if i.warning != "" {
		line += "\nWARNING: " + i.warning
	}
	return line
}

// selection says which results to download and how. The zero value means all of the
// latest reply.
type selection struct {
	kinds             []string
	reply, position   int // counted from 1; 0 is not set
	allReplies        bool
	format, outputDir string
	wait              time.Duration
	newChat           bool // the chat was just started, so all of it is loaded
}

func (what selection) check() {
	hub.RequireAbsolute(what.outputDir)
	if what.reply > 0 && what.allReplies {
		js.Fail("Set reply or all_replies, not both.")
	}
}

// targets finds the selected results. final means that waiting longer will not add any.
func (g *Gemini) targets(what selection) (found []*item, final bool) {
	add := func(reply int, media []string, captions []js.V) {
		for i, kind := range media {
			if (len(what.kinds) == 0 || slices.Contains(what.kinds, kind)) && (what.position == 0 || what.position == i+1) {
				t := &item{kind: kind, reply: reply, position: i + 1}
				if i < len(captions) {
					t.caption = captions[i].Str()
				}
				found = append(found, t)
			}
		}
	}
	if what.reply == 0 && !what.allReplies {
		add(0, g.call("artifacts", nil).Strings(), nil)
		return found, false
	}
	n := 0
	for _, m := range g.call("messages", nil).List() {
		if m.S("role") != "gemini" {
			continue
		}
		n++
		if what.allReplies || what.reply == n {
			add(n, m.Get("media").Strings(), m.L("captions"))
		}
	}
	if what.reply > n {
		js.Fail("Reply %d does not exist; this chat has %d.", what.reply, n)
	}
	return found, what.reply > 0 && what.reply < n
}

// lastReply is the number of the latest reply, for file names. It is 0 when the chat
// cannot be loaded completely.
func (g *Gemini) lastReply(newChat bool) (n int) {
	whole := newChat
	if !whole {
		js.Quiet(func() { g.awake(func() { whole = g.loadAll() }) })
	}
	if whole {
		for _, m := range g.call("messages", nil).List() {
			if m.S("role") == "gemini" {
				n++
			}
		}
	}
	return n
}

// outcome is what one blocking download did.
type outcome struct {
	items   []*item
	mapping string
	timing  timing
}

func (o outcome) result(end string) mcp.Result {
	var lines []string
	failed := true
	for _, i := range o.items {
		lines = append(lines, i.line())
		failed = failed && i.err != ""
	}
	if o.mapping != "" {
		lines = append(lines, "mapping: "+o.mapping)
	}
	if spent := o.timing.line(); spent != "" {
		lines = append(lines, spent)
	}
	return mcp.Result{Text: strings.Join(lines, "\n") + end, IsError: failed}
}

// download saves the selected results. One failed file does not stop the others.
func (g *Gemini) download(what selection, progress mcp.Progress) outcome {
	o := outcome{timing: timing{}}
	g.exclusive(func() {
		what.check()
		g.downloadAll(what, g.authorize(), false, o.timing, progress, hooks{
			stopped: func() bool { return false },
			chat:    func(string) {},
			listed:  func([]*item) {},
			skip:    func(*item) bool { return false },
			done:    func(i *item) { o.items = append(o.items, i) },
			mapping: func(file string) { o.mapping = file },
		})
	})
	return o
}

// hooks tell the caller of downloadAll what happens.
type hooks struct {
	stopped func() bool
	chat    func(id string)
	listed  func([]*item)
	skip    func(*item) bool
	done    func(*item)
	mapping func(file string)
}

func (g *Gemini) downloadAll(what selection, chat string, numbered bool, spent timing, progress mcp.Progress, on hooks) {
	defer spent.spend("total", time.Now())
	const tooLong = "The chat is too long to load completely, so its replies cannot be numbered. Nothing was downloaded."
	// Replies are counted from the top, which is only right once the whole chat is loaded.
	if what.reply > 0 || what.allReplies {
		since, whole := time.Now(), false
		g.awake(func() { whole = g.loadAll() })
		if !whole {
			js.Fail(tooLong)
		}
		spent.spend("load", since)
	}
	// Videos and music can appear long after the text of the reply is done.
	waiting := time.Now()
	end := waiting.Add(what.wait)
	var targets []*item
	var peeked time.Time
	for {
		if time.Since(peeked) >= g.timing.Peek {
			g.awake(func() { js.Sleep(g.timing.Poll) })
			peeked = time.Now()
		}
		var final bool
		targets, final = g.targets(what)
		if len(targets) > 0 || final || !time.Now().Before(end) || on.stopped() {
			break
		}
		progress("Waiting for a result from Gemini")
		js.Sleep(g.timing.Poll)
	}
	spent.spend("wait", waiting)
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
	latest := what.reply == 0 && !what.allReplies
	if latest && (what.outputDir != "" || numbered) {
		since := time.Now()
		n := g.lastReply(what.newChat)
		if n == 0 && numbered {
			js.Fail(tooLong)
		}
		if n > 0 {
			exact := what
			exact.reply = n
			targets, _ = g.targets(exact)
		}
		spent.spend("load", since)
	}
	chat = g.sameChat(chat)
	on.chat(chat)
	on.listed(targets)
	hub.OutputDir(what.outputDir)
	for _, t := range targets {
		if on.stopped() {
			break
		}
		if on.skip(t) {
			continue
		}
		t.latest = latest
		if err := js.Try(func() {
			queued := time.Now()
			var file string
			downloads.Run(func() {
				g.awake(func() {
					chat = g.sameChat(chat)
					spent.spend("show", queued)
					file = g.downloadOne(t, what.format, progress, spent)
				})
			})
			since := time.Now()
			t.path = file
			if what.outputDir != "" {
				t.path = hub.MoveAs(file, what.outputDir, clearName(t.reply, t.position, t.caption, realExt(file)))
			}
			spent["files"]++
			if what.outputDir != "" {
				if mapping, err := addToMapping(what.outputDir, t.path, t); err != nil {
					t.warning = "The file was saved, but mapping.json was not updated: " + err.Error()
				} else {
					on.mapping(filepath.Clean(mapping))
				}
			}
			spent.spend("save", since)
		}); err != nil {
			t.err = err.Error()
		}
		js.Quiet(func() { g.call("menuClose", nil) })
		on.done(t)
	}
}

func (g *Gemini) downloadOne(t *item, format string, progress mcp.Progress, spent timing) string {
	mark := time.Now()
	step := func(name string) {
		spent.spend(name, mark)
		mark = time.Now()
	}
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
				step("menu")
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

	step("prepare")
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
	step("transfer")
	return done.S("filename")
}

// downloadMissed explains what the page and browser showed when no download started.
func (g *Gemini) downloadMissed(t *item, since string, options []string) {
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
