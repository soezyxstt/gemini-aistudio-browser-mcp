// Package gemini drives the Gemini web app through the browser extension.
package gemini

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/bridge"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/hub"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
)

type Timing struct {
	Poll          time.Duration
	DownloadStart time.Duration // for a download to begin
	Confirm       time.Duration // for the prompt to leave the prompt box
	Ready         time.Duration // for the page to load
	Peek          time.Duration // between two looks at a hidden tab
}

func DefaultTiming() Timing {
	return Timing{
		Poll: 700 * time.Millisecond, DownloadStart: 60 * time.Second, Confirm: 10 * time.Second,
		Ready: 12 * time.Second, Peek: 15 * time.Second,
	}
}

// Gemini is one tab. All waiting happens here and not in the page, because Chrome slows
// down timers in tabs that are not visible.
type Gemini struct {
	bridge   *bridge.Channel
	access   *hub.Access
	showTabs bool
	timing   Timing
	step     time.Duration

	busy  bool
	lit   bool // the tab is being shown on purpose
	fresh bool // the first prompt of a new chat was sent and its ID is not known yet
	job   *job // the background download that runs in this tab
}

func newGemini(c *bridge.Channel, access *hub.Access, timing Timing, showTabs bool) *Gemini {
	return &Gemini{bridge: c, access: access, timing: timing, showTabs: showTabs, step: min(timing.Poll, 250*time.Millisecond)}
}

// Only one tab can be visible, and Chrome does not say which tab started a download, so
// parallel tabs take turns.
var visible, downloads js.Queue

func (g *Gemini) exclusive(fn func()) {
	if g.job != nil {
		js.Fail(`This Gemini tab is busy with download job %[1]s. Check it with gemini_download {"job": "%[1]s"}, end it with gemini_stop, or use another "tab".`, g.job.id)
	}
	if g.busy {
		js.Fail(`This Gemini tab is still busy with another command. Wait, or use another "tab" for parallel chats.`)
	}
	g.busy = true
	defer func() { g.busy = false }()
	fn()
}

// awake shows the tab while fn runs and then goes back to the tab that was open. Gemini
// ignores clicks and postpones rendering in a hidden tab.
func (g *Gemini) awake(fn func()) {
	if !g.showTabs || g.lit || g.Status().T("visible") {
		fn()
		return
	}
	visible.Run(func() {
		to := g.call("wake", nil)
		g.lit = true
		defer func() {
			g.lit = false
			js.Quiet(func() { g.call("unwake", js.P{"to": to}) })
		}()
		js.Quiet(func() {
			js.Poll(2*time.Second, g.step, func() js.V { return g.Status().Get("visible") })
		})
		fn()
	})
}

func (g *Gemini) shown(fn func()) { g.exclusive(func() { g.awake(fn) }) }

// peek gives a hidden tab time to render, then reads it.
func (g *Gemini) peek() (r js.V) {
	g.awake(func() {
		end := time.Now().Add(4 * g.timing.Poll)
		for first, last := true, ""; ; first = false {
			js.Sleep(g.timing.Poll)
			r = g.call("read", nil)
			same := !first && r.S("text") == last
			if (same && (r.T("complete") || r.T("generating"))) || !time.Now().Before(end) {
				return
			}
			last = r.S("text")
		}
	})
	return r
}

// until repeats check until its result is truthy and returns it, or fails with message.
func (g *Gemini) until(d time.Duration, message string, check func() js.V) js.V {
	v := js.Poll(d, g.step, check)
	if !v.Truthy() {
		js.Fail("%s", message)
	}
	return v
}

func (g *Gemini) untilOK(d time.Duration, message string, check func() bool) {
	g.until(d, message, func() js.V { return js.V{X: check()} })
}

func (g *Gemini) call(method string, params js.P, timeout ...time.Duration) js.V {
	return g.bridge.Call(method, params, timeout...)
}

func (g *Gemini) Status() js.V { return g.call("status", nil) }

// loading reads the status while the page may be reloading, when errors are expected.
func (g *Gemini) loading() (s js.V) {
	js.Quiet(func() { s = g.call("status", nil, 2*time.Second) })
	return s
}

// ---- chats and permission ----

// authorize records a chat of this session and asks permission for any other chat. It
// returns the ID of the chat.
func (g *Gemini) authorize() string {
	id := g.Status().S("conversationId")
	if id == "" {
		return ""
	}
	g.claim(id)
	g.access.RequireChat(g.bridge, id)
	return id
}

// sameChat makes sure that the tab still shows the chat that permission was given for,
// because the user can move to another one at any time.
func (g *Gemini) sameChat(id string) string {
	now := g.Status().S("conversationId")
	if now == id {
		return id
	}
	if id == "" {
		g.claim(now)
		if g.access.IsAllowed(now) {
			return now
		}
	}
	js.Fail("The tab now shows another chat. Open the chat again with gemini_open_chat, then retry.")
	return ""
}

func (g *Gemini) claim(id string) {
	if id == "" || !g.fresh {
		return
	}
	g.fresh = false
	g.access.AddCreated(id, "")
}

var chatRef = regexp.MustCompile(`(?:/app/)?([\w-]+)/?(?:[?#].*)?$`)

func (g *Gemini) openChat(ref string) string {
	m := chatRef.FindStringSubmatch(ref)
	if m == nil {
		js.Fail("Chat ID not recognized.")
	}
	id := m[1]
	g.shown(func() { g.showChat(id) })
	return id
}

func (g *Gemini) showChat(id string) {
	g.claim(g.Status().S("conversationId"))
	g.access.RequireChat(g.bridge, id)
	g.requireCleanComposer()
	g.fresh = false
	g.call("openChat", js.P{"id": id})
	g.untilOK(25*time.Second, "The chat did not open. It may have been deleted or belong to another account.", func() bool {
		s := g.loading()
		return s.S("conversationId") == id && s.N("responseCount") > 0 && s.T("editorReady")
	})
}

func (g *Gemini) messages() (c chat) {
	g.shown(func() {
		id := g.authorize()
		c.whole = g.loadAll()
		c.messages = g.call("messages", nil).List()
		g.sameChat(id)
		replies := 0
		for i, m := range c.messages {
			if !c.whole {
				break
			}
			m.Obj().Set("turn", float64(i+1))
			if m.S("role") == "gemini" {
				replies++
				m.Obj().Set("reply", float64(replies))
			}
		}
		c.url = "https://gemini.google.com/app"
		if id != "" {
			c.url += "/" + id
			if titles := g.call("chatTitles", js.P{"ids": []string{id}}).List(); len(titles) > 0 {
				c.title = js.Trim(squeeze(titles[0].S("title")))
			}
		}
		if c.title == "" {
			c.title = "Gemini chat"
		}
	})
	return c
}

// loadAll loads older messages until no more appear. It returns false when time runs out.
func (g *Gemini) loadAll() bool {
	end := time.Now().Add(60 * g.timing.Poll)
	last, since := "", time.Now()
	for {
		var s js.V
		if err := js.Try(func() { s = g.call("older", nil) }); err != nil {
			if strings.Contains(err.Error(), "Unknown command") {
				js.Fail("The browser extension is older than this server. Reload it in chrome://extensions, then reload the Gemini tab.")
			}
			js.Must(err)
		}
		if !s.T("scrolls") {
			return true
		}
		if now := fmt.Sprintf("%v/%v", s.N("count"), s.N("media")); now != last {
			last, since = now, time.Now()
		} else if time.Since(since) >= 7*g.timing.Poll {
			return true
		}
		if !time.Now().Before(end) {
			return false
		}
		js.Sleep(g.timing.Poll)
	}
}

// Close closes this tab, only when it holds no work, draft or chat of the user.
func (g *Gemini) Close() {
	g.exclusive(func() {
		s := g.Status()
		id := s.S("conversationId")
		g.claim(id)
		if id != "" && !g.access.IsAllowed(id) {
			js.Fail("This tab shows a chat that was not created in this session; the user may be using it. The tab was not closed.")
		}
		if s.T("generating") || s.T("working") {
			js.Fail("Gemini is still working in this tab. Wait, or call gemini_stop.")
		}
		g.requireCleanComposer()
		g.call("closeTab", nil)
		g.untilOK(5*time.Second, "The tab did not close. The browser may be asking for confirmation in that tab.", func() bool {
			return !g.bridge.Connected()
		})
		g.fresh = false
	})
}

func (g *Gemini) Ready() {
	js.Poll(g.timing.Ready, g.step, func() (ok js.V) {
		js.Quiet(func() {
			d := g.call("diagnose", nil)
			ok.X = d.T("editor") && d.T("newChat") && d.T("modelMenu")
		})
		return ok
	})
}

// stop does not take the lock: it must be able to stop a gemini_ask that is waiting.
func (g *Gemini) stop() string {
	if g.job != nil {
		g.job.stop = true
		return "stopping download job " + g.job.id + " after the current file"
	}
	g.authorize()
	if !g.Status().T("generating") {
		return "Nothing is running."
	}
	g.untilOK(10*time.Second, "Gemini has not stopped yet. Check its tab.", func() bool {
		// Deep Research shows a confirmation dialog; the next call presses it.
		g.call("stop", nil)
		js.Sleep(g.step)
		return !g.Status().T("generating")
	})
	return "stopped"
}

func (g *Gemini) temporary() {
	g.call("temporaryOn", nil)
	g.untilOK(5*time.Second, "Temporary chat did not turn on.", func() bool {
		s := g.Status()
		return s.T("temporary") && s.T("editorReady")
	})
}

func (g *Gemini) newChat() {
	g.claim(g.Status().S("conversationId"))
	g.fresh = false
	g.call("newChat", nil)
	g.untilOK(15*time.Second, "The new chat did not open.", func() bool {
		// Leaving a temporary chat reloads the page.
		s := g.loading()
		return s.T("editorReady") && s.N("responseCount") == 0 && !s.T("conversationId") && !s.T("activeTool") && !s.T("temporary")
	})
}

func (g *Gemini) setMode(mode string) {
	g.shown(func() {
		g.requireCleanComposer()
		// The mode belongs to the chat, so switching means starting a new one.
		if s := g.Status(); s.S("mode") != mode && !s.T("canSwitchMode") {
			g.newChat()
		}
		g.switchMode(mode)
	})
}

func (g *Gemini) switchMode(mode string) {
	s := g.Status()
	if s.S("mode") == mode {
		return
	}
	if !s.T("canSwitchMode") {
		js.Fail("This chat is in %s mode and cannot be switched. Use new_chat: true for %s mode.", js.String(s.Get("mode")), mode)
	}
	g.call("setMode", js.P{"mode": mode})
	g.untilOK(5*time.Second, "Mode "+mode+" did not become active after it was selected.", func() bool {
		v := g.Status()
		return v.S("mode") == mode && v.T("editorReady")
	})
}

func (g *Gemini) requireCleanComposer() {
	var s js.V
	g.untilOK(15*time.Second, "Prompt box not found. Make sure you are signed in to Gemini.", func() bool {
		s = g.Status()
		return s.T("editorReady")
	})
	if s.T("generating") {
		js.Fail("Gemini is still answering. Wait until it finishes.")
	}
	if !s.T("editorEmpty") || len(s.L("attachments")) > 0 {
		js.Fail("There is a draft or attachment in the Gemini prompt box. Send or delete it first.")
	}
}

// ---- tools and model menus ----

func (g *Gemini) openMenu(kind string) []js.V {
	g.call("menuOpen", js.P{"kind": kind})
	role := "menuitemradio"
	if kind == "tools" {
		role = "menuitemcheckbox"
	}
	return g.until(5*time.Second, "The Gemini "+kind+" menu did not open.", func() js.V {
		items := g.call("menuItems", nil)
		return when(len(withRole(items.List(), role)) > 0, items)
	}).List()
}

// openSubmenu opens a submenu and returns only its items. The last one holds "More tools"
// (tools menu) or "Thinking level" (model menu).
func (g *Gemini) openSubmenu(items []js.V, last bool) []js.V {
	var parents []js.V
	known := map[string]bool{}
	for _, i := range items {
		known[i.S("label")] = true
		if i.T("popup") {
			parents = append(parents, i)
		}
	}
	if len(parents) == 0 {
		return nil
	}
	label := parents[0].S("label")
	if last {
		label = parents[len(parents)-1].S("label")
	}
	g.call("menuClick", js.P{"label": label})
	var extra []js.V
	g.untilOK(3*time.Second, `Submenu "`+label+`" did not open.`, func() bool {
		extra = nil
		for _, i := range g.call("menuItems", nil).List() {
			if !known[i.S("label")] {
				extra = append(extra, i)
			}
		}
		return len(extra) > 0
	})
	return extra
}

func (g *Gemini) withMenu(kind string, fn func(items []js.V)) {
	defer js.Quiet(func() { g.call("menuClose", nil) })
	fn(g.openMenu(kind))
}

func (g *Gemini) selectTool(name string) {
	g.withMenu("tools", func(items []js.V) {
		all := withRole(items, "menuitemcheckbox")
		hit := find(all, "label", name)
		if hit.IsNull() {
			more := withRole(g.openSubmenu(items, true), "menuitemcheckbox")
			all = append(all, more...)
			hit = find(more, "label", name)
		}
		if hit.IsNull() {
			js.Fail(`Tool "%s" not found. Options: %s`, name, join(all, "label"))
		}
		if !hit.T("checked") {
			g.call("menuClick", js.P{"label": hit.S("label")})
		}
	})
	g.untilOK(10*time.Second, `Tool "`+name+`" did not become active after it was selected.`, func() bool {
		s := g.Status()
		return s.T("activeTool") && s.T("editorReady")
	})
}

// ---- tool options: aspect ratio, format, resolution, length, genre and so on ----

func (g *Gemini) optionChoices(name string) []js.V {
	g.call("optionOpen", js.P{"name": name})
	return g.until(3*time.Second, `The choices for "`+name+`" did not open.`, func() js.V {
		items := g.call("optionItems", nil)
		return when(len(items.List()) > 0, items)
	}).List()
}

func (g *Gemini) closeOptions() {
	js.Quiet(func() { g.call("menuClose", nil) })
	g.untilOK(3*time.Second, "The options menu did not close.", func() bool {
		return len(g.call("optionItems", nil).List()) == 0
	})
}

func (g *Gemini) setOption(name, value string) {
	all := g.until(5*time.Second, "This tool has no options.", func() js.V {
		v := g.call("options", nil)
		return when(len(v.List()) > 0, v)
	}).List()
	opt := find(all, "name", name)
	if opt.IsNull() {
		js.Fail(`Option "%s" not found. Options: %s`, name, join(all, "name"))
	}
	label := opt.S("name")
	if opt.T("disabled") {
		js.Fail(`Option "%s" is not available together with the other active choices.`, label)
	}
	items := g.optionChoices(label)
	hit := find(items, "label", value)
	if hit.IsNull() { // "16:9" also means "Landscape (16:9)"
		for _, i := range items {
			if strings.Contains(strings.ToLower(i.S("label")), "("+strings.ToLower(js.Trim(value))+")") {
				hit = i
				break
			}
		}
	}
	if hit.IsNull() {
		g.closeOptions()
		js.Fail(`%s "%s" not found. Options: %s`, label, value, join(items, "label"))
	}
	if hit.T("checked") {
		g.closeOptions()
		return
	}
	g.call("optionPick", js.P{"label": hit.S("label")})
	g.untilOK(5*time.Second, label+" did not change after it was selected.", func() bool {
		for _, o := range g.call("options", nil).List() {
			if o.S("name") == label {
				return o.T("value") && js.String(o.Get("value")) != js.String(opt.Get("value"))
			}
		}
		return false
	})
}

// toolOptions reads the options of a tool in a new chat, then leaves the page on an empty chat.
func (g *Gemini) toolOptions(tool string) *js.Obj {
	out := js.NewObj()
	g.shown(func() {
		g.requireCleanComposer()
		g.newChat()
		defer js.Quiet(g.newChat)
		g.selectTool(tool)
		js.Sleep(g.timing.Poll)
		for _, o := range g.call("options", nil).List() {
			name := o.S("name")
			if o.T("disabled") {
				out.Set(name, "unavailable")
				continue
			}
			var labels []string
			for _, i := range g.optionChoices(name) {
				labels = append(labels, i.S("label")+mark(i, "checked", " [active]"))
			}
			out.Set(name, labels)
			g.closeOptions()
		}
	})
	return js.NewObj("tool", tool, "options", out)
}

func (g *Gemini) history(query string) (chats js.V) {
	g.exclusive(func() {
		g.access.RequireHistory(g.bridge)
		chats = g.call("history", js.P{"query": query}, 30*time.Second)
	})
	return chats
}

func (g *Gemini) usage() (u js.V) {
	g.exclusive(func() { u = g.call("usage", nil, 30*time.Second) })
	return u
}

func (g *Gemini) setModel(model, thinkingLevel string) (now string) {
	choose := func(items []js.V, wanted, what string) {
		radios := withRole(items, "menuitemradio")
		if len(radios) == 0 {
			js.Fail("%s cannot be selected in this mode.", what)
		}
		for _, i := range radios {
			if !js.Same(i.S("label"), wanted) && !js.Same(i.S("detail"), wanted) {
				continue
			}
			if i.T("locked") {
				js.Fail(`%s "%s" is not available on this account's plan.`, what, wanted)
			}
			if !i.T("checked") {
				g.call("menuClick", js.P{"label": i.S("label")})
			}
			return
		}
		js.Fail(`%s "%s" not found. Options: %s`, what, wanted, strings.Join(describe(radios), ", "))
	}
	g.shown(func() {
		if model != "" {
			g.withMenu("model", func(items []js.V) { choose(items, model, "Model") })
		}
		if thinkingLevel != "" {
			js.Sleep(g.step)
			g.withMenu("model", func(items []js.V) { choose(g.openSubmenu(items, true), thinkingLevel, "Thinking level") })
		}
		js.Sleep(g.step)
		now = js.String(g.Status().Get("model"))
	})
	return now
}

// ---- connectors, skills and styles through the @ menu ----

func (g *Gemini) typeText(text string) {
	for _, ch := range text {
		g.call("type", js.P{"text": string(ch)})
		js.Sleep(min(g.step, 60*time.Millisecond))
	}
}

func (g *Gemini) openMentions() []js.V {
	g.call("type", js.P{"text": "@"})
	return g.until(5*time.Second, "The connector list (@) did not appear.", func() js.V {
		items := g.call("mentionItems", nil)
		return when(len(items.List()) > 0, items)
	}).List()
}

func (g *Gemini) mention(name string, index int) {
	items := g.openMentions()
	hit := find(items, "name", name)
	if hit.IsNull() {
		// The first list is limited per group, so filter it by typing the name.
		first, _, _ := strings.Cut(name, " ")
		for _, part := range []string{first, name[len(first):]} {
			if !hit.IsNull() || part == "" {
				continue
			}
			g.typeText(part)
			hit = js.Poll(2500*time.Millisecond, g.step, func() js.V {
				items = g.call("mentionItems", nil).List()
				return find(items, "name", name)
			})
		}
	}
	if hit.IsNull() {
		near := join(items, "name")
		if near != "" {
			near = " Similar: " + near
		}
		js.Fail(`"%s" is not in Gemini's @ list.%s`, name, near)
	}
	g.call("mentionPick", js.P{"name": hit.S("name")})
	g.untilOK(5*time.Second, `"`+name+`" was not added to the prompt.`, func() bool {
		return len(g.Status().L("mentions")) == index+1
	})
}

func (g *Gemini) capabilities(query string) *js.Obj {
	out := js.NewObj()
	g.shown(func() {
		g.requireCleanComposer()
		var mentions []js.V
		func() {
			defer js.Quiet(func() { g.call("clear", nil) })
			mentions = g.openMentions()
			if query != "" {
				g.typeText(query)
				js.Sleep(2 * g.timing.Poll)
				mentions = g.call("mentionItems", nil).List()
			}
		}()
		groups := js.NewObj()
		for _, m := range mentions {
			group := m.S("group")
			if group == "" {
				group = "Other"
			}
			names, _ := groups.Get(group).X.([]string)
			groups.Set(group, append(names, m.S("name")))
		}
		out.Set("mentions", groups)
		if query != "" {
			return
		}
		tools, models, thinking := []string{}, []string{}, []string{}
		g.withMenu("tools", func(items []js.V) {
			for _, i := range withRole(slices.Concat(items, g.openSubmenu(items, true)), "menuitemcheckbox") {
				tools = append(tools, i.S("label"))
			}
		})
		g.withMenu("model", func(items []js.V) {
			models = describe(withRole(items, "menuitemradio"))
			thinking = describe(withRole(g.openSubmenu(items, true), "menuitemradio"))
		})
		out.Set("tools", tools).Set("models", models).Set("thinking_levels", thinking)
	})
	return out
}

// ---- notebooks and files ----

var notebookEntry = regexp.MustCompile(`(?i)notebook`)

func (g *Gemini) attachNotebook(name string, expected int) {
	g.withMenu("tools", func(items []js.V) {
		label := ""
		for _, i := range g.openSubmenu(items, false) { // "More uploads"
			if notebookEntry.MatchString(i.S("label")) {
				label = i.S("label")
				break
			}
		}
		if label == "" {
			js.Fail("Notebook attachments are not available in this mode.")
		}
		g.call("menuClick", js.P{"label": label})
		if err := js.Try(func() {
			names := g.until(15*time.Second, "The notebook list did not appear.", func() js.V {
				v := g.call("notebookItems", nil)
				return when(len(v.List()) > 0, v)
			}).Strings()
			at := slices.IndexFunc(names, func(n string) bool { return js.Same(n, name) })
			if at < 0 {
				js.Fail(`Notebook "%s" not found. Options: %s`, name, strings.Join(names, ", "))
			}
			g.call("notebookPick", js.P{"name": names[at]})
			g.until(5*time.Second, "The add notebook button is disabled.", func() js.V { return g.call("notebookAdd", nil) })
		}); err != nil {
			js.Quiet(func() { g.call("notebookCancel", nil) })
			js.Must(err)
		}
	})
	g.untilOK(30*time.Second, `Notebook "`+name+`" was not attached.`, func() bool {
		a := g.Status().L("attachments")
		return len(a) == expected && loaded(a)
	})
}

func (g *Gemini) attach(f hub.File, expected int) {
	hub.SendFile(f, g.call)
	g.untilOK(15*time.Second, `Gemini rejected the file "`+f.Name()+`" (type, size or account limit).`, func() bool {
		return len(g.Status().L("attachments")) >= expected
	})
	g.untilOK(5*time.Minute, `The upload of "`+f.Name()+`" did not finish.`, func() bool {
		return loaded(g.Status().L("attachments"))
	})
}

// ---- send and read ----

type request struct {
	newChat, temporary         bool
	mode, tool                 string
	files, notebooks, mentions []string
	options                    *js.Obj
	wait                       time.Duration
}

// reply is what the page shows, with the server's verdict on it.
type reply struct {
	js.V
	status string
}

func (g *Gemini) ask(prompt string, q request, progress mcp.Progress) (r reply) {
	g.exclusive(func() {
		started := time.Now()
		if q.temporary && q.mode == "task" {
			js.Fail("Task mode is not available in a temporary chat.")
		}
		files := hub.CheckFiles(q.files, "GEMINI_MCP_FILE_ROOTS")
		if !q.newChat && !q.temporary {
			g.authorize()
		}
		g.awake(func() {
			g.requireCleanComposer()
			if q.newChat || q.temporary {
				g.newChat()
			}
			if err := js.Try(func() { g.compose(prompt, q, files, progress) }); err != nil {
				js.Quiet(func() { g.call("clear", nil) })
				js.Must(err)
			}
			// Record a chat ID that appeared since authorize; otherwise our own chat would need permission.
			id := g.Status().S("conversationId")
			g.claim(id)
			g.fresh = id == ""
			// Clicked exactly once and never repeated, so that a prompt cannot be sent twice.
			g.call("send", nil)
			g.until(g.timing.Confirm, "Could not confirm that the prompt was sent. If the tab is hidden, it may only be sent once the tab is shown. Check the Gemini tab before trying again.",
				func() js.V { return g.Status().Get("editorEmpty") })
		})
		r = g.wait(max(0, q.wait-time.Since(started)), progress)
	})
	return r
}

// compose fills the prompt box. Nothing is sent yet.
func (g *Gemini) compose(prompt string, q request, files []hub.File, progress mcp.Progress) {
	if q.temporary {
		g.temporary()
	} else if q.mode != "" {
		g.switchMode(q.mode)
	}
	if q.tool != "" {
		g.selectTool(q.tool)
	}
	for _, name := range q.options.Keys() {
		g.setOption(name, q.options.Get(name).Str())
	}
	for i, f := range files {
		progress(fmt.Sprintf("Uploading %s (%d/%d)", f.Name(), i+1, len(files)))
		g.attach(f, i+1)
	}
	for i, n := range q.notebooks {
		g.attachNotebook(n, len(files)+i+1)
	}
	for i, m := range q.mentions {
		g.mention(m, i)
	}
	g.call("insert", js.P{"prompt": prompt})
	g.until(10*time.Second, "The send button is disabled; the prompt was not sent.", func() js.V { return g.Status().Get("canSend") })
	s := g.Status()
	if len(s.L("attachments")) != len(files)+len(q.notebooks) || len(s.L("mentions")) != len(q.mentions) {
		js.Fail("Attachments or connectors changed before sending; the prompt was not sent.")
	}
}

func (g *Gemini) getResponse(wait time.Duration, progress mcp.Progress) (r reply) {
	g.exclusive(func() {
		g.authorize()
		r = g.wait(wait, progress)
	})
	return r
}

var chatURL = regexp.MustCompile(`/app/([\w-]+)`)

func (g *Gemini) claimURL(url string) {
	if m := chatURL.FindStringSubmatch(url); m != nil {
		g.claim(m[1])
	}
}

func (g *Gemini) wait(wait time.Duration, progress mcp.Progress) reply {
	end := time.Now().Add(wait)
	first, last := true, ""
	stableSince := time.Now()
	var peeked time.Time
	for {
		r := g.call("read", nil)
		// Marks in a hidden tab can be stale, so the result is trusted only after showing the tab.
		if !r.T("visible") && (r.T("awaiting") || r.T("found")) {
			due := time.Since(peeked) >= g.timing.Peek || !time.Now().Before(end)
			if due || (r.T("complete") && peeked.IsZero()) {
				r = g.peek()
				peeked = time.Now()
				if r.T("found") && r.T("complete") {
					g.claimURL(r.S("url"))
					return reply{r, "complete"}
				}
			} else {
				r = js.V{X: r.Obj().Copy().Set("complete", false).Set("generating", true)}
			}
		}
		g.claimURL(r.S("url"))
		text := r.S("text")
		if first || text != last {
			first, last = false, text
			stableSince = time.Now()
			progress(fmt.Sprintf("%d characters received", js.Len(text)))
		}
		// The task stands still until the user acts, so waiting longer is useless.
		if r.T("waitingForUser") {
			return reply{r, "waiting_for_user"}
		}
		stable := time.Since(stableSince)
		if r.T("found") && r.T("complete") && (stable >= g.timing.Poll || wait == 0) {
			return reply{r, "complete"}
		}
		// A fallback for when Google changes the mark of a finished reply.
		if r.T("found") && text != "" && !r.T("generating") && stable >= 15*time.Second {
			return reply{r, "probably_complete"}
		}
		if !time.Now().Before(end) {
			if r.T("found") || r.T("awaiting") {
				return reply{r, "generating"}
			}
			return reply{r, "none"}
		}
		js.Sleep(g.timing.Poll)
	}
}

// ---- small helpers ----

func when(ok bool, v js.V) js.V {
	if ok {
		return v
	}
	return js.V{}
}

func withRole(items []js.V, role string) []js.V {
	var out []js.V
	for _, i := range items {
		if i.S("role") == role {
			out = append(out, i)
		}
	}
	return out
}

func find(items []js.V, key, wanted string) js.V {
	for _, i := range items {
		if js.Same(i.S(key), wanted) {
			return i
		}
	}
	return js.V{}
}

func join(items []js.V, key string) string {
	var out []string
	for _, i := range items {
		out = append(out, i.S(key))
	}
	return strings.Join(out, ", ")
}

func loaded(attachments []js.V) bool {
	return !slices.ContainsFunc(attachments, func(a js.V) bool { return a.T("loading") })
}

func mark(i js.V, key, text string) string {
	if i.T(key) {
		return text
	}
	return ""
}

func describe(items []js.V) []string {
	out := []string{}
	for _, i := range items {
		detail := ""
		if d := i.S("detail"); d != "" {
			detail = " (" + d + ")"
		}
		out = append(out, i.S("label")+detail+mark(i, "checked", " [active]")+mark(i, "locked", " [locked]"))
	}
	return out
}
