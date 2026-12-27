// Package studio drives the Google AI Studio web app through the browser extension.
package studio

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
	Confirm       time.Duration // for the page to react to Run
	Step          time.Duration // for a click or setting to take effect
	Render        time.Duration // for a reply to finish rendering
	Media         time.Duration // without changes before audio counts as complete
	AudioCheck    time.Duration // for confirming that an audio file is complete
	Page          time.Duration // for a page to load
}

func DefaultTiming() Timing {
	return Timing{
		Poll: 700 * time.Millisecond, DownloadStart: 30 * time.Second, Confirm: 15 * time.Second, Step: 5 * time.Second,
		Render: 12 * time.Second, Media: 3 * time.Second, AudioCheck: 45 * time.Second, Page: 12 * time.Second,
	}
}

type modelRow struct {
	id, name, area string
	paid           bool
	badges         []string
}

// models is the model list, shared by every tab.
type models struct {
	at   time.Time
	rows []modelRow
}

// Studio is one tab. All waiting happens here and not in the page, because Chrome slows
// down timers in tabs that are not visible.
type Studio struct {
	channel  *bridge.Channel
	access   *hub.Access
	models   *models
	showTabs bool
	timing   Timing
	tick     time.Duration

	busy        bool
	fresh       bool // Run was pressed in a new chat and its ID is not known yet
	speechChars int  // characters spoken in the last speech run
}

func newStudio(c *bridge.Channel, access *hub.Access, m *models, timing Timing, showTabs bool) *Studio {
	return &Studio{channel: c, access: access, models: m, timing: timing, showTabs: showTabs, tick: min(timing.Poll, 200*time.Millisecond)}
}

// Only one tab can be visible, and Chrome does not say which tab started a download, so
// parallel tabs take turns.
var visible, downloads js.Queue

func (s *Studio) exclusive(fn func()) {
	if s.busy {
		js.Fail(`This tab is still busy with another command. Wait, or use another "tab" for parallel jobs.`)
	}
	s.busy = true
	defer func() { s.busy = false }()
	fn()
}

// until repeats check until its result is truthy and returns it, or fails with message.
// It waits for timing.Step unless another duration is given.
func (s *Studio) until(message string, check func() js.V, d ...time.Duration) js.V {
	limit := s.timing.Step
	if len(d) > 0 {
		limit = d[0]
	}
	v := js.Poll(limit, s.tick, check)
	if !v.Truthy() {
		js.Fail("%s", message)
	}
	return v
}

func (s *Studio) untilOK(message string, check func() bool, d ...time.Duration) {
	s.until(message, func() js.V { return js.V{X: check()} }, d...)
}

// list waits until a command returns a list that is not empty.
func (s *Studio) list(method, message string, d ...time.Duration) []js.V {
	return s.until(message, func() js.V {
		v := s.call(method, nil)
		return when(len(v.List()) > 0, v)
	}, d...).List()
}

func (s *Studio) call(method string, params js.P, timeout ...time.Duration) js.V {
	return s.channel.Call(method, params, timeout...)
}

func (s *Studio) raw() js.V { return s.call("status", nil) }

// ---- state and permission ----

func (s *Studio) Ready() {
	js.Poll(s.timing.Page, s.tick, func() (ok js.V) {
		js.Quiet(func() {
			v := s.raw()
			ok.X = v.T("settled") || v.T("editorReady") || v.T("hasContent") || v.T("dialog") || v.T("needsPaidKey")
		})
		return ok
	})
}

// Status reads the page and records the chat ID when it belongs to this session.
func (s *Studio) Status() js.V {
	v := s.raw()
	id, title := v.S("conversationId"), v.S("title")
	if id != "" {
		if s.fresh && v.T("sentHere") {
			s.fresh = false
			s.access.AddCreated(id, title)
		} else if s.access.IsCreated(id) {
			s.access.AddCreated(id, title)
		}
	}
	// The content of a chat of someone else is not reported before it is allowed.
	locked := v.T("hasContent") && !v.T("sentHere")
	if id != "" {
		locked = !s.access.IsAllowed(id)
	}
	out := v.Obj().Copy().Set("locked", locked)
	if locked {
		out.Set("title", nil)
	}
	return js.V{X: out}
}

func (s *Studio) hasID() js.V { return s.Status().Get("conversationId") }

func (s *Studio) authorize() js.V {
	v := s.Status()
	if !v.T("locked") {
		return v
	}
	id := v.S("conversationId")
	if id == "" {
		js.Fail("The conversation in this tab was not created in this session. Use new_chat: true.")
	}
	s.access.RequireChat(s.channel, id)
	return s.Status()
}

func blockers(v js.V) {
	if v.T("dialog") {
		js.Fail(`A dialog is open in AI Studio that the user must handle: "%s"`, js.String(v.Get("dialog")))
	}
	if v.T("generating") {
		js.Fail("AI Studio is still working on the previous request. Wait, or call aistudio_stop.")
	}
}

// requireClean fails when the page holds a draft. Speech text of this session may be replaced.
func (s *Studio) requireClean(allowOwnSpeech bool) js.V {
	v := s.Status()
	blockers(v)
	ownSpeech := allowOwnSpeech && v.S("page") == "speech" && v.T("sentHere")
	if (!v.T("editorEmpty") && !ownSpeech) || len(v.L("attachments")) > 0 {
		js.Fail("There is a draft or attachment in AI Studio. Send or delete it first.")
	}
	return v
}

func requireFree(v js.V) {
	if v.T("needsPaidKey") {
		js.Fail(`Model %s is not available without a paid plan or API key. Nothing was sent. Page message: "%s"`, js.String(v.Get("model")), js.String(v.Get("needsPaidKey")))
	}
	if v.T("paidKeySelected") {
		js.Fail("A paid API key is selected in AI Studio, so usage could be billed. Deselect that key on the page first.")
	}
}

// ---- navigation ----

func (s *Studio) goTo(target js.P, message string, ready func(js.V) bool) js.V {
	before := s.Status()
	s.awaitID(before)
	s.call("goto", target)
	s.fresh = false
	return s.until(message, func() js.V {
		var v js.V
		// The page reloads, so errors are expected for a moment.
		js.Quiet(func() { v = s.call("status", nil, 2*time.Second) })
		return when(!v.IsNull() && js.String(v.Get("pageId")) != js.String(before.Get("pageId")) && ready(v), v)
	}, 40*time.Second)
}

// awaitID gives the ID of a new chat time to appear, a few seconds after the reply, so
// that the chat stays known as one of this session.
func (s *Studio) awaitID(v js.V) {
	if s.fresh && v.S("page") == "chat" {
		js.Quiet(func() { js.Poll(s.timing.Page, s.tick, s.hasID) })
	}
}

func (s *Studio) newPage(area, model string) {
	page := pageOf(area)
	v := s.goTo(js.P{"kind": page, "model": js.Or(model)},
		"The new AI Studio page did not open. Check the tab: there may be a dialog, you may be signed out, or the model may be unknown.",
		func(v js.V) bool {
			return v.S("page") == page && v.N("turnCount") == 0 && !v.T("conversationId") && v.T("model") && (model == "" || v.S("model") == model)
		})
	// For some models the music page shows no prompt box.
	s.untilOK("The prompt box did not appear for model "+v.S("model")+". This model may not be usable from the AI Studio page with this account.", func() bool {
		v := s.raw()
		return (v.T("editorReady") && v.T("settled")) || v.T("needsPaidKey")
	}, s.timing.Page)
}

func (s *Studio) newChat(area, model string) (now js.V) {
	s.exclusive(func() {
		v := s.requireClean(true)
		current := areaOf(v.S("model"))
		wanted := area
		if model != "" {
			model = s.resolveModel(model)
			wanted = areaOf(model)
			if area != "" && wanted != area {
				js.Fail("Model %s is not for the %s area.", model, area)
			}
		} else {
			if wanted == "" {
				wanted = current
				if wanted == "unsupported" {
					wanted = "chat"
				}
			}
			model = defaultModel[wanted]
			if wanted == current {
				model = v.S("model")
			}
		}
		s.newPage(wanted, model)
		now = s.Status()
		requireFree(now)
	})
	return now
}

var chatRef = regexp.MustCompile(`(?:/prompts/)?([\w-]+)/?(?:[?#].*)?$`)

func (s *Studio) openChat(ref string) string {
	m := chatRef.FindStringSubmatch(ref)
	if m == nil || m[1] == "new_chat" {
		js.Fail("Chat ID not recognized.")
	}
	id := m[1]
	s.exclusive(func() {
		s.Status() // records a chat of this session whose ID just appeared
		s.requireClean(true)
		s.access.RequireChat(s.channel, id)
		s.goTo(js.P{"kind": "chat", "id": id}, "The chat did not open. It may have been deleted or belong to another account.",
			func(v js.V) bool { return v.S("conversationId") == id && v.N("turnCount") > 0 })
	})
	return id
}

func (s *Studio) messages() (all []js.V) {
	s.exclusive(func() {
		s.authorize()
		s.awake(func() {
			end := time.Now().Add(s.timing.Render)
			for last := ""; ; {
				now := s.call("messages", nil)
				all = now.List()
				mark := js.JSON(now)
				hasText := slices.ContainsFunc(all, func(m js.V) bool { return m.T("text") })
				if (mark == last && hasText) || len(all) == 0 || !time.Now().Before(end) {
					return
				}
				last = mark
				js.Sleep(s.tick)
			}
		})
	})
	return all
}

// Close closes this tab, only when it holds no work, draft or chat of the user.
func (s *Studio) Close() {
	s.exclusive(func() {
		v := s.Status()
		if v.T("locked") {
			js.Fail("This tab shows a chat that was not created in this session; the user may be using it. The tab was not closed.")
		}
		s.requireClean(true)
		s.awaitID(v)
		s.call("closeTab", nil)
		s.untilOK("The tab did not close. The browser may be asking for confirmation in that tab.", func() bool { return !s.channel.Connected() })
		s.fresh = false
	})
}

// stop does not take the lock: it must be able to stop a request that is being waited for.
func (s *Studio) stop() bool {
	if !s.authorize().T("generating") {
		return false
	}
	s.call("stop", nil)
	s.untilOK("AI Studio has not stopped yet. Check its tab.", func() bool { return !s.raw().T("generating") }, 10*time.Second)
	return true
}

// ---- models ----

func (s *Studio) closeDialog() {
	s.until("The panel did not close.", func() js.V { return s.call("closeDialog", nil) })
}

// withPanel runs fn while a panel of ours is open, then closes it.
func (s *Studio) withPanel(open, fn func()) {
	blockers(s.raw())
	if open != nil {
		open()
	}
	defer js.Quiet(s.closeDialog)
	fn()
}

func (s *Studio) openModels() []js.V {
	s.call("modelOpen", nil)
	s.list("models", "The model list did not appear.", 10*time.Second)
	before := len(s.call("models", nil).List())
	s.call("modelAll", nil)
	return s.until("The full model list did not appear.", func() js.V {
		v := s.call("models", nil)
		full := slices.ContainsFunc(v.List(), func(m js.V) bool { return areaOf(m.S("id")) != "chat" })
		return when(len(v.List()) >= before && full, v)
	}).List()
}

var paidBadge = regexp.MustCompile(`(?i)paid`)

func (s *Studio) loadModels() []modelRow {
	var rows []modelRow
	s.withPanel(nil, func() {
		for _, m := range s.openModels() {
			badges := append([]string{}, m.Get("badges").Strings()...)
			rows = append(rows, modelRow{
				id: m.S("id"), name: m.S("name"), area: areaOf(m.S("id")), badges: badges,
				paid: slices.ContainsFunc(badges, paidBadge.MatchString),
			})
		}
	})
	*s.models = models{at: time.Now(), rows: rows}
	return rows
}

func (s *Studio) listModels(area string) []any {
	out := []any{}
	s.exclusive(func() {
		rows := s.loadModels()
		current := s.raw().S("model")
		for _, r := range rows {
			if area == "" || r.area == area {
				out = append(out, js.NewObj("id", r.id, "name", r.name, "area", r.area, "paid", r.paid, "badges", r.badges, "current", r.id == current))
			}
		}
	})
	return out
}

func (s *Studio) resolveModel(wanted string) string {
	rows := s.models.rows
	if rows == nil || time.Since(s.models.at) >= 10*time.Minute {
		rows = s.loadModels()
	}
	key := js.Norm(strings.TrimPrefix(wanted, "models/"))
	at := slices.IndexFunc(rows, func(r modelRow) bool { return js.Norm(r.id) == key })
	if at < 0 {
		at = slices.IndexFunc(rows, func(r modelRow) bool { return js.Norm(r.name) == key })
	}
	if at < 0 {
		var ids []string
		for _, r := range rows {
			ids = append(ids, r.id)
		}
		js.Fail(`Model "%s" not found. Options: %s`, wanted, strings.Join(ids, ", "))
	}
	hit := rows[at]
	if hit.paid {
		js.Fail(`Model %s is marked "Paid": it needs a paid plan or API key. The model was not changed.`, hit.id)
	}
	if hit.area == "unsupported" {
		js.Fail("Model %s uses a page that is not supported (Live, agent or similar).", hit.id)
	}
	return hit.id
}

var switchDialog = regexp.MustCompile(`(?i)switch model`)

func (s *Studio) setModel(wanted string) (id string) {
	s.exclusive(func() {
		s.authorize()
		v := s.requireClean(true)
		id = s.resolveModel(wanted)
		if v.S("model") == id {
			return
		}
		page, empty := v.S("page"), v.N("turnCount") == 0
		switch {
		case (empty && page != "speech") || pageOf(areaOf(id)) != page:
			if v.N("turnCount") > 0 {
				js.Fail("Model %s uses a different page. Start with aistudio_new_chat and that model.", id)
			}
			s.newPage(areaOf(id), id)
		case page == "speech":
			s.newPage("speech", id)
		default:
			s.openModels()
			s.call("modelPick", js.P{"id": id})
			s.untilOK("Model "+id+" did not become active after it was selected.", func() bool {
				now := s.raw()
				if now.S("model") == id && !now.T("dialog") {
					return true
				}
				if switchDialog.MatchString(now.S("dialog")) {
					s.closeDialog()
					js.Fail("Switching to %s would clear this chat. Use aistudio_new_chat with that model.", id)
				}
				return false
			}, 10*time.Second)
		}
		now := s.raw()
		if now.T("needsPaidKey") && v.T("model") {
			js.Quiet(func() { s.newPage(areaOf(v.S("model")), v.S("model")) })
		}
		requireFree(now)
	})
	return id
}

// ---- files ----

func (s *Studio) attach(f hub.File, expected int) {
	hub.SendFile(f, s.call)
	state := func() []js.V {
		v := s.raw()
		// For example a request for Google Drive access: only the user may approve it.
		if v.T("dialog") {
			js.Fail(`AI Studio showed a dialog while uploading "%s": "%s". Handle it in the tab, then try again.`, f.Name(), js.String(v.Get("dialog")))
		}
		return v.L("attachments")
	}
	s.untilOK(`AI Studio rejected the file "`+f.Name()+`" (type, size or model).`, func() bool { return len(state()) >= expected }, 20*time.Second)
	s.untilOK(`The upload of "`+f.Name()+`" did not finish.`, func() bool {
		return !slices.ContainsFunc(state(), func(a js.V) bool { return a.T("loading") })
	}, 5*time.Minute)
}

// ---- send and read ----

type request struct {
	area, model string
	newChat     bool
	settings    *js.Obj
	files       []string
	wait        time.Duration
}

// reply is what the page shows, with the server's verdict on it.
type reply struct {
	js.V
	status   string
	notices  []string
	model    string
	applied  *js.Obj
	speakers []js.V
	notes    []string
}

// submit prepares the page, calls fill and then presses Run exactly once. An error before
// Run clears the draft and sends nothing. verify gets the page state just before Run.
func (s *Studio) submit(q request, progress mcp.Progress, fill func(), verify func(js.V)) (applied *js.Obj, model string) {
	s.speechChars = 0
	// A new page does not touch the content of the open chat.
	if !q.newChat {
		s.authorize()
	}
	v := s.requireClean(q.newChat)
	if q.model != "" {
		q.model = s.resolveModel(q.model)
		if a := areaOf(q.model); a != q.area && !(q.area == "chat" && a == "video") {
			js.Fail("Model %s is not for this tool (area %s).", q.model, a)
		}
	}
	if q.newChat {
		wanted := q.model
		if wanted == "" {
			wanted = defaultModel[q.area]
			if m := v.S("model"); m != "" && areaOf(m) == q.area {
				wanted = m
			}
		}
		s.newPage(q.area, wanted)
	} else {
		if v.S("page") != pageOf(q.area) {
			js.Fail("This tab shows a different page. Use new_chat: true.")
		}
		if q.model != "" && q.model != v.S("model") {
			js.Fail("This chat uses %s. Change it with aistudio_set_model, or use new_chat: true.", js.String(v.Get("model")))
		}
	}
	requireFree(s.raw())
	if err := js.Try(func() {
		fill()
		if q.settings.Len() > 0 {
			progress("Applying settings")
		}
		applied = s.apply(q.settings)
		var ready js.V
		s.untilOK("The Run button is disabled; nothing was sent.", func() bool {
			ready = s.raw()
			blockers(ready)
			requireFree(ready)
			return ready.T("canRun")
		}, 10*time.Second)
		verify(ready)
		model = ready.S("model")
	}); err != nil {
		js.Quiet(func() { s.call("clear", nil) })
		js.Must(err)
	}
	// Status also records a chat ID that appeared since authorize; otherwise our own chat would need permission.
	s.fresh = !s.hasID().Truthy()
	// Clicked exactly once and never repeated, so that nothing is sent or billed twice.
	s.call("send", nil)
	s.untilOK("Could not confirm that the request was sent. Check the AI Studio tab before trying again.", func() bool {
		r := s.call("read", nil)
		if r.T("dialog") {
			js.Fail(`After Run, AI Studio showed a dialog: "%s". The user must handle it in the tab; do not resend before checking it.`, js.String(r.Get("dialog")))
		}
		return r.T("ran") || r.T("found")
	}, s.timing.Confirm)
	return applied, model
}

func (s *Studio) ask(prompt string, q request, progress mcp.Progress) (r reply) {
	s.exclusive(func() {
		started := time.Now()
		files := hub.CheckFiles(q.files, "AISTUDIO_MCP_FILE_ROOTS")
		applied, model := s.submit(q, progress, func() {
			for i, f := range files {
				progress(fmt.Sprintf("Uploading %s (%d/%d)", f.Name(), i+1, len(files)))
				s.attach(f, i+1)
			}
			s.call("insert", js.P{"prompt": prompt})
		}, func(v js.V) {
			if len(v.L("attachments")) != len(files) {
				js.Fail("Attachments changed before sending; the prompt was not sent.")
			}
		})
		r = s.wait(max(0, q.wait-time.Since(started)), progress)
		r.applied, r.model = applied, model
	})
	return r
}

func (s *Studio) getResponse(wait time.Duration, progress mcp.Progress) (r reply) {
	s.exclusive(func() {
		s.authorize()
		r = s.wait(wait, progress)
	})
	return r
}

// awake runs fn while the tab is visible.
func (s *Studio) awake(fn func()) {
	if !s.showTabs || s.raw().T("visible") {
		fn()
		return
	}
	visible.Run(func() {
		to := s.call("wake", nil)
		defer js.Quiet(func() { s.call("unwake", js.P{"to": to}) })
		js.Quiet(func() {
			js.Poll(2*time.Second, s.tick, func() js.V { return s.raw().Get("visible") })
		})
		fn()
	})
}

// contentMark changes whenever the content of a reply does.
func contentMark(r js.V) string {
	return fmt.Sprintf("%s\n%d\n%s", r.S("text"), len(r.L("files")), js.String(r.Get("mediaSize")))
}

func hasAudio(r js.V) bool { return slices.Contains(r.Get("files").Strings(), "audio") }

// rendered reads until the content is complete and no longer changes.
func (s *Studio) rendered() js.V {
	end := time.Now().Add(s.timing.Render)
	first, last := true, ""
	since := time.Now()
	for {
		r := s.call("read", nil)
		mark := js.String(r.Get("complete")) + "\n" + contentMark(r)
		same := !first && mark == last
		if !same {
			since = time.Now()
		}
		var quiet time.Duration
		if hasAudio(r) || !r.T("visible") {
			quiet = s.timing.Media
		}
		settled := same && time.Since(since) >= quiet
		hasContent := r.T("text") || len(r.L("files")) > 0
		if r.T("dialog") || r.T("generating") || (settled && r.T("complete") && hasContent) || !time.Now().Before(end) {
			return r
		}
		first, last = false, mark
		js.Sleep(s.timing.Poll)
	}
}

var refused = regexp.MustCompile(`(?i)failed to generate`)

func (s *Studio) wait(wait time.Duration, progress mcp.Progress) reply {
	end := time.Now().Add(wait)
	first, last := true, ""
	stableSince := time.Now()
	var notices []string // a short message can disappear before the final result is read
	note := func(r js.V) {
		for _, n := range r.Get("notices").Strings() {
			if !slices.Contains(notices, n) {
				notices = append(notices, n)
			}
		}
	}
	for {
		r := s.call("read", nil)
		note(r)
		media := slices.ContainsFunc(r.Get("files").Strings(), func(k string) bool { return k != "code" })
		shown := false
		if !r.T("visible") && !media && !r.T("generating") && !r.T("dialog") && (r.T("ran") || r.T("found")) {
			s.awake(func() { r = s.rendered() })
			shown = !r.T("generating")
			note(r)
		}
		text, files := r.S("text"), len(r.L("files"))
		if mark := contentMark(r); first || mark != last {
			first, last = false, mark
			stableSince = time.Now()
			progress(fmt.Sprintf("%d characters, %d files", js.Len(text), files))
		}
		stable := time.Since(stableSince)
		finish := func(status string) reply {
			s.Status() // records the ID of a new chat when it has appeared
			return reply{V: r, status: status, notices: notices, model: r.S("model")}
		}
		found, ran, complete, generating := r.T("found"), r.T("ran"), r.T("complete"), r.T("generating")
		if r.T("dialog") {
			return finish("needs_user")
		}
		// The page writes a refusal (quota, permission) as a normal reply.
		if complete && files == 0 && js.Len(text) < 400 && slices.ContainsFunc(r.Get("notices").Strings(), refused.MatchString) {
			return finish("failed")
		}
		if shown {
			switch {
			case complete && (text != "" || files > 0):
				return finish("complete")
			case !r.T("visible") && !found:
				return finish("hidden")
			case found:
				return finish("probably_complete")
			case ran:
				return finish("failed")
			}
			return finish("none")
		}
		settle := s.timing.Poll
		if hasAudio(r) {
			settle = s.timing.Media
		}
		if complete && (stable >= settle || wait == 0) {
			return finish("complete")
		}
		// Finished without a result: usually the quota is used up or the request was refused.
		patience := 8 * s.timing.Poll
		if r.T("pending") {
			patience = 30 * s.timing.Poll
		}
		if ran && !generating && !found && stable >= max(patience, 400*time.Millisecond) {
			return finish("failed")
		}
		// A fallback for when Google changes the mark of a finished reply.
		if found && !generating && stable >= 15*time.Second {
			return finish("probably_complete")
		}
		if !time.Now().Before(end) {
			if found || generating || ran {
				return finish("generating")
			}
			return finish("none")
		}
		js.Sleep(s.timing.Poll)
	}
}

func when(ok bool, v js.V) js.V {
	if ok {
		return v
	}
	return js.V{}
}
