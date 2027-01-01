package gemini

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
)

const (
	beat    = 5 * time.Second
	stale   = 20 * time.Second // silent for this long means that its server is gone
	keepFor = 30 * 24 * time.Hour
)

// job is a background download. Its record on disk has the same format as in the Node
// server, so it can be resumed after a restart.
type job struct {
	id, chat            string
	what                selection
	items               []*item
	timing              timing
	state, err, mapping string
	updated             time.Time

	stop bool
	done chan struct{} // closed when it no longer runs here
}

// jobs runs on the js loop.
type jobs struct{ live map[string]*job }

func jobFile(id string) string {
	dir := os.Getenv("GEMINI_MCP_STATE_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		js.Must(err)
		dir = filepath.Join(home, ".gemini-browser-mcp")
	}
	return filepath.Join(dir, "jobs", id+".json")
}

func (s *jobs) create(chat string, what selection) *job {
	var b [4]byte
	_, _ = rand.Read(b[:]) // never fails
	j := &job{id: "dl-" + hex.EncodeToString(b[:]), chat: chat, what: what, timing: timing{}}
	dir := filepath.Dir(jobFile(j.id))
	js.Must(os.MkdirAll(dir, 0o777))
	entries, err := os.ReadDir(dir)
	js.Must(err)
	for _, e := range entries {
		if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > keepFor {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	s.begin(j)
	return j
}

func (s *jobs) begin(j *job) {
	j.state, j.err, j.stop = "running", "", false
	js.Must(j.save())
	s.live[j.id] = j
	done := make(chan struct{})
	j.done = done
	go func() {
		t := time.NewTicker(beat)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				js.Enter(func() {
					if s.live[j.id] == j {
						_ = j.save()
					}
				})
			}
		}
	}()
}

func (s *jobs) end(j *job, state, problem string) {
	j.state, j.err = state, problem
	_ = j.save()
	close(j.done)
	delete(s.live, j.id)
}

func (s *jobs) get(id string) *job {
	if j := s.live[id]; j != nil {
		return j
	}
	data, err := os.ReadFile(jobFile(id))
	v, bad := js.Parse(data)
	if err != nil || bad != nil {
		js.Fail("Download job %s was not found. Jobs are kept for 30 days on this computer.", id)
	}
	what := v.Get("what")
	j := &job{
		id: id, chat: v.S("chat"), timing: timing{}, state: v.S("state"), err: v.S("error"), mapping: v.S("mapping"),
		what: selection{
			kinds: what.Get("kinds").Strings(), reply: number(what, "reply"), position: number(what, "position"),
			allReplies: what.T("allReplies"), format: what.S("format"), outputDir: what.S("outputDir"),
		},
	}
	for _, i := range v.L("items") {
		j.items = append(j.items, &item{
			kind: i.S("kind"), reply: number(i, "reply"), position: number(i, "position"),
			state: i.S("state"), path: i.S("path"), err: i.S("error"),
		})
	}
	for _, k := range v.Get("timing").Obj().Keys() {
		j.timing[k] = v.Get("timing").N(k)
	}
	j.updated, _ = time.Parse(time.RFC3339, v.S("updated"))
	if j.state == "running" {
		j.state = "interrupted"
		if time.Since(j.updated) < stale {
			j.state = "running elsewhere"
		}
	}
	return j
}

func number(v js.V, key string) int {
	if !v.T(key) {
		return 0
	}
	return int(v.N(key))
}

func (j *job) save() error {
	kinds := []any{}
	for _, k := range j.what.kinds {
		kinds = append(kinds, k)
	}
	what := js.NewObj("kinds", kinds, "allReplies", j.what.allReplies, "waitMs", float64(j.what.wait.Milliseconds()))
	for key, n := range map[string]int{"reply": j.what.reply, "position": j.what.position} {
		if n > 0 {
			what.Set(key, n)
		}
	}
	for key, s := range map[string]string{"format": j.what.format, "outputDir": j.what.outputDir} {
		if s != "" {
			what.Set(key, s)
		}
	}
	items := []any{}
	for _, i := range j.items {
		o := js.NewObj("kind", i.kind, "reply", i.reply, "position", i.position, "state", i.state)
		if i.path != "" {
			o.Set("path", i.path)
		}
		if i.err != "" {
			o.Set("error", i.err)
		}
		items = append(items, o)
	}
	spent := js.NewObj()
	for k, ms := range j.timing {
		spent.Set(k, ms)
	}
	data := js.NewObj("id", j.id, "chat", js.Or(j.chat), "what", what, "items", items, "timing", spent,
		"state", j.state, "error", js.Or(j.err), "updated", time.Now().UTC().Format("2006-01-02T15:04:05.000Z"))
	if j.mapping != "" {
		data.Set("mapping", j.mapping)
	}
	return replaceFile(jobFile(j.id), js.Pretty(data)+"\n")
}

func (j *job) running() bool { return strings.HasPrefix(j.state, "running") }

func (j *job) describe() string {
	var saved, failed []*item
	for _, i := range j.items {
		switch i.state {
		case "saved":
			saved = append(saved, i)
		case "failed":
			failed = append(failed, i)
		}
	}
	progress := "no files listed yet"
	if len(j.items) > 0 {
		progress = fmt.Sprintf("%d of %d saved, %d failed", len(saved), len(j.items), len(failed))
	}
	lines := []string{fmt.Sprintf("job: %s (%s)", j.id, j.state), "progress: " + progress}
	if j.err != "" {
		lines = append(lines, "error: "+j.err)
	}
	if !j.running() {
		for _, i := range saved {
			lines = append(lines, i.line())
		}
	}
	for _, i := range failed {
		lines = append(lines, i.line())
	}
	if j.mapping != "" {
		lines = append(lines, "mapping: "+j.mapping)
	}
	if spent := j.timing.line(); spent != "" && !j.running() {
		lines = append(lines, spent)
	}
	switch j.state {
	case "running":
		lines = append(lines, fmt.Sprintf(`next: check again later with {"job": "%s"}; gemini_stop ends it after the current file`, j.id))
	case "running elsewhere":
		lines = append(lines, "next: another agent session is running this job, or its server stopped less than 20 seconds ago; check again later")
	case "complete":
	default:
		lines = append(lines, fmt.Sprintf(`next: fetch only the missing files with {"job": "%s", "resume": true}`, j.id))
	}
	return strings.Join(lines, "\n")
}

// timing says where the time went, in milliseconds for each step.
type timing map[string]float64

func (t timing) spend(name string, since time.Time) {
	t[name] += float64(time.Since(since).Milliseconds())
}

// line is empty when no file was fetched.
func (t timing) line() string {
	n := t["files"]
	if n == 0 {
		return ""
	}
	var steps []string
	for _, s := range [][2]string{
		{"show", "show tab"}, {"menu", "open menu"}, {"prepare", "Gemini prepares file"}, {"transfer", "browser transfer"}, {"save", "save"},
	} {
		steps = append(steps, fmt.Sprintf("%s %.1f s", s[1], t[s[0]]/n/1000))
	}
	return fmt.Sprintf("timing: %.1f s total, %.1f s loading chat, %.1f s waiting for a result; per file, average of %.0f: %s",
		t["total"]/1000, t["load"]/1000, t["wait"]/1000, n, strings.Join(steps, ", "))
}

// background starts a download and returns once it runs. Permission for the chat is asked
// before the job exists, and the tab stays busy until the job ends. With old, only files
// that are still missing are fetched.
func (g *Gemini) background(store *jobs, what selection, old *job) *job {
	j := old
	started := make(chan error, 1)
	js.Go(func() {
		running := false
		err := js.Try(func() {
			g.exclusive(func() {
				if old == nil {
					what.check()
					j = store.create(g.authorize(), what)
				} else {
					if j.chat == "" {
						js.Fail("This job belongs to a chat that cannot be opened again. Start a new download instead.")
					}
					// The same way as gemini_open_chat, including its permission card.
					if g.Status().S("conversationId") != j.chat {
						g.awake(func() { g.showChat(j.chat) })
					}
					g.authorize()
					store.begin(j)
				}
				g.job = j
				defer func() { g.job = nil }()
				running = true
				started <- nil
				g.work(store, j)
			})
		})
		if !running {
			started <- err
		}
	})
	var err error
	js.Await(func() { err = <-started })
	js.Must(err)
	return j
}

func (g *Gemini) work(store *jobs, j *job) {
	type key struct {
		reply, position int
		kind            string
	}
	keyOf := func(i *item) key { return key{i.reply, i.position, i.kind} }
	find := func(i *item) *item {
		for _, x := range j.items {
			if keyOf(x) == keyOf(i) {
				return x
			}
		}
		return nil
	}
	err := js.Try(func() {
		g.downloadAll(j.what, j.chat, true, j.timing, func(string) {}, hooks{
			stopped: func() bool { return j.stop },
			chat:    func(id string) { j.chat = id },
			listed: func(targets []*item) {
				var items []*item
				now := map[key]bool{}
				for _, t := range targets {
					now[keyOf(t)] = true
					i := find(t)
					if i == nil || i.state != "saved" || !exists(i.path) {
						i = &item{kind: t.kind, reply: t.reply, position: t.position, state: "waiting"}
					}
					items = append(items, i)
				}
				for _, i := range j.items {
					if now[keyOf(i)] {
						continue
					}
					if i.state != "saved" {
						i.state, i.err = "failed", "This result is no longer in the chat."
					}
					items = append(items, i)
				}
				j.items = items
				// The latest reply can change before the job is resumed, so its number is kept.
				if !j.what.allReplies {
					j.what.reply = targets[0].reply
				}
				js.Must(j.save())
			},
			skip: func(t *item) bool { return find(t).state == "saved" },
			done: func(t *item) {
				i := find(t)
				i.state, i.path, i.err = "saved", t.path, t.err
				if t.err != "" {
					i.state = "failed"
				}
				_ = j.save()
			},
			mapping: func(file string) { j.mapping = file },
		})
	})
	state, problem := "complete", ""
	for _, i := range j.items {
		if i.state != "saved" {
			state = "incomplete"
		}
	}
	if err != nil {
		state, problem = "failed", err.Error()
	} else if state == "incomplete" && j.stop {
		state = "stopped"
	}
	store.end(j, state, problem)
}

func exists(file string) bool {
	_, err := os.Stat(file)
	return err == nil
}

// downloadTool runs the gemini_download tool.
func downloadTool(store *jobs, tab func() *Gemini, a js.V, p mcp.Progress) mcp.Result {
	id, resume := a.S("job"), a.T("resume")
	if resume && id == "" {
		return mcp.Error("Set job to the id of the job to resume.")
	}
	if id != "" {
		j := store.get(id)
		switch {
		case !resume || j.state == "complete":
			return mcp.Result{Text: j.describe(), IsError: j.state == "failed"}
		case j.running():
			return mcp.Error(j.describe())
		}
		return mcp.Text(tab().background(store, selection{}, j).describe())
	}
	what := selection{
		kinds: a.Get("kinds").Strings(), reply: number(a, "reply"), position: number(a, "position"), allReplies: a.T("all_replies"),
		format: a.S("format"), outputDir: a.S("output_dir"), wait: seconds(a.Get("wait_seconds")),
	}
	g := tab()
	if a.T("background") {
		return mcp.Text(g.background(store, what, nil).describe())
	}
	return g.download(what, p).result("")
}
