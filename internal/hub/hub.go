// Package hub holds what the Gemini and AI Studio servers share: browser tabs, Google
// accounts, permissions for chats, and local files.
package hub

import (
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/bridge"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
)

const (
	Main    = "main"
	maxTabs = 4
)

// Page drives one tab.
type Page interface {
	Ready()       // waits until the page has loaded
	Status() js.V // reads the page state
	Close()       // closes the tab when nothing in it would be lost
}

type Config struct {
	Product  string // "Gemini" or "AI Studio"
	Version  string
	Bridge   *bridge.Bridge
	OpenURL  func(url string) error
	AppURL   *url.URL
	Accounts []int         // account numbers to try when looking for an email
	Connect  time.Duration // how long a tab may take to connect
	// Mismatch explains what to do when the extension has another version. Optional.
	Mismatch func(extension string) string
}

// Hub manages the tabs of one server. Its methods run on the js loop.
type Hub[T Page] struct {
	Config
	New func(*bridge.Channel) T

	names     []string // in the order they were opened, main first
	tabs      map[string]T
	opening   map[string]*opening
	account   int // Google account number in the browser (/u/0, /u/1, ...); -1 is the default address
	switched  bool
	positions map[string]int // email -> account number found earlier
}

type opening struct {
	done chan struct{}
	err  error
}

func New[T Page](c Config, newPage func(*bridge.Channel) T) *Hub[T] {
	h := &Hub[T]{Config: c, New: newPage, tabs: map[string]T{}, opening: map[string]*opening{}, account: -1, positions: map[string]int{}}
	h.add(Main)
	return h
}

func (h *Hub[T]) add(name string) {
	h.names = append(h.names, name)
	h.tabs[name] = h.New(h.Bridge.Channel(name))
}

func (h *Hub[T]) Main() T { return h.tabs[Main] }

func (h *Hub[T]) MainChannel() *bridge.Channel { return h.Bridge.Channel(Main) }

// Each visits every tab, opened first to last.
func (h *Hub[T]) Each(fn func(name string, page T, connected bool)) {
	for _, name := range slices.Clone(h.names) {
		if page, ok := h.tabs[name]; ok {
			fn(name, page, h.Bridge.Channel(name).Connected())
		}
	}
}

var userPath = regexp.MustCompile(`^/u/\d+`)

func (h *Hub[T]) address(c *bridge.Channel) string {
	u := *h.AppURL
	if h.account >= 0 {
		u.RawPath = ""
		u.Path = fmt.Sprintf("/u/%d%s", h.account, userPath.ReplaceAllString(h.AppURL.Path, ""))
	}
	return fmt.Sprintf("%s#mcpToken=%s&mcpPort=%d", u.String(), c.Token, h.Bridge.Port)
}

type closed struct{ name, err string }

// closeTabs closes idle tabs. The main tab goes last, because the others were opened through it.
func (h *Hub[T]) closeTabs(names []string) []closed {
	names = slices.Clone(names)
	slices.SortStableFunc(names, func(a, b string) int {
		switch {
		case a == b:
			return 0
		case a == Main:
			return 1
		case b == Main:
			return -1
		}
		return 0
	})
	var out []closed
	for _, name := range names {
		c := closed{name: name}
		if err := js.Try(func() {
			if h.Bridge.Channel(name).Connected() {
				h.tabs[name].Close()
			}
			if name != Main {
				delete(h.tabs, name)
				h.names = slices.DeleteFunc(h.names, func(n string) bool { return n == name })
			}
		}); err != nil {
			c.err = err.Error()
		}
		out = append(out, c)
	}
	return out
}

// CloseTab runs the close_tab tool.
func (h *Hub[T]) CloseTab(name string) mcp.Result {
	names := []string{name}
	if name == "all" {
		names = h.names
	} else if _, ok := h.tabs[name]; !ok {
		js.Fail(`Tab "%s" does not exist. Open tabs: %s`, name, strings.Join(h.names, ", "))
	}
	var lines []string
	failed := false
	for _, c := range h.closeTabs(names) {
		state := "closed"
		if c.err != "" {
			state, failed = "FAILED - "+c.err, true
		}
		lines = append(lines, c.name+": "+state)
	}
	return mcp.Result{Text: strings.Join(lines, "\n"), IsError: failed}
}

// useAccount switches accounts. Tabs of the old account are closed first; the switch is
// cancelled when one of them is still in use.
func (h *Hub[T]) useAccount(n int) {
	if n == h.account {
		return
	}
	connected := false
	h.Each(func(_ string, _ T, on bool) { connected = connected || on })
	var old []closed
	if connected {
		old = h.closeTabs(h.names)
	}
	var stuck []string
	for _, c := range old {
		// Our tab may be the only one in its window. It is replaced instead of closed.
		if c.err != "" && !strings.Contains(c.err, "only tab in that window") {
			stuck = append(stuck, c.name+": "+c.err)
		}
	}
	if len(stuck) > 0 {
		js.Fail("The account was not switched. %s", strings.Join(stuck, " "))
	}
	h.account = n
	h.switched = true
}

// connect connects the main tab and reads its account, which is "" when the page does not show it.
func (h *Hub[T]) connect(d time.Duration) (email string, ok bool) {
	c := h.MainChannel()
	if !c.Connected() || h.switched {
		h.switched = false
		c.Drop()
		var err error
		address := h.address(c)
		js.Await(func() { err = h.OpenURL(address) })
		js.Must(err)
		if !c.WaitForConnection(d) {
			return "", false
		}
	}
	h.Main().Ready()
	return strings.ToLower(c.Call("status", nil).S("account")), true
}

// findAccount opens accounts until the page shows the wanted email, because the browser
// only knows accounts by their number.
func (h *Hub[T]) findAccount(wanted string) {
	if h.MainChannel().Connected() && !h.switched {
		if email, _ := h.connect(h.Connect); email == wanted {
			return
		}
	}
	order := h.Accounts
	if n, ok := h.positions[wanted]; ok {
		order = []int{n}
	}
	seen := map[string]bool{}
	for _, n := range order {
		if at, known := h.positions[wanted]; h.taken(n) && !(known && at == n) {
			continue // belongs to another account
		}
		h.useAccount(n)
		email, _ := h.connect(min(h.Connect, 12*time.Second))
		if email == "" {
			continue
		}
		if email == wanted {
			h.positions[email] = n
			return
		}
		if seen[email] {
			break // a number past the last account leads back to the same one
		}
		seen[email] = true
		h.positions[email] = n
	}
	delete(h.positions, wanted)
	// Do not leave a tab of the wrong account in use.
	h.closeTabs(h.names)
	h.MainChannel().Drop()
	js.Fail("Account %s was not found in this browser profile. Make sure it is signed in. Nothing was sent.", wanted)
}

func (h *Hub[T]) taken(n int) bool {
	for _, at := range h.positions {
		if at == n {
			return true
		}
	}
	return false
}

var emailFormat = regexp.MustCompile(`^(?:[a-z0-9_'+\-]+\.)*[a-z0-9_'+\-]*[a-z0-9_+-]@(?:[a-z0-9][a-z0-9\-]*\.)+[a-z]{2,}$`)

// Open runs the open_..._browser_connection tool.
func (h *Hub[T]) Open(tool string, args js.V) mcp.Result {
	var email string
	if args.Has("account") {
		email = strings.ToLower(js.Trim(args.S("account")))
		if !emailFormat.MatchString(email) {
			return mcp.Invalid(tool, "Invalid email address at account")
		}
		h.findAccount(email)
	} else {
		var ok bool
		if email, ok = h.connect(h.Connect); !ok {
			return mcp.Error("Not connected. Make sure the " + h.Product + " Browser MCP Bridge extension is enabled in the browser that opened and that you are signed in, then try again.")
		}
	}
	lines := []string{"connected"}
	if email != "" {
		lines = append(lines, "account: "+email)
	}
	if note := h.VersionNote(); note != "" {
		lines = append(lines, note)
	}
	return mcp.Text(strings.Join(lines, "\n"))
}

// Tab returns a tab and opens it on first use. Extra tabs are opened by the extension, so
// they are always in the same browser profile as the main tab.
func (h *Hub[T]) Tab(name string) T {
	c := h.Bridge.Channel(name)
	if name == Main || c.Connected() {
		return h.tabs[name]
	}
	if _, ok := h.tabs[name]; !ok {
		if len(h.tabs) >= maxTabs {
			js.Fail("At most %d tabs. Use an existing one: %s", maxTabs, strings.Join(h.names, ", "))
		}
		h.add(name)
	}
	page := h.tabs[name]
	o := h.opening[name]
	if o != nil { // another call is already opening it
		js.Await(func() { <-o.done })
	} else {
		o = &opening{done: make(chan struct{})}
		h.opening[name] = o
		o.err = js.Try(func() {
			h.MainChannel().Call("openTab", js.P{"url": h.address(c)})
			if !c.WaitForConnection(h.Connect) {
				js.Fail(`Tab "%s" is not connected.`, name)
			}
			page.Ready()
		})
		delete(h.opening, name)
		close(o.done)
	}
	js.Must(o.err)
	return page
}

// VersionNote is empty when the extension matches this server.
func (h *Hub[T]) VersionNote() string {
	v := "unknown"
	js.Quiet(func() { v = js.String(h.MainChannel().Call("version", nil)) })
	if v == h.Version {
		return ""
	}
	if h.Mismatch != nil {
		return h.Mismatch(v)
	}
	return fmt.Sprintf("Extension version %s, server version %s. Reload the extension in chrome://extensions, then reload the tab of %s.", v, h.Version, h.Product)
}

// Missing lists the page parts that the extension no longer recognises.
func Missing(c *bridge.Channel) []string {
	parts := c.Call("diagnose", nil)
	missing := []string{}
	for _, k := range parts.Obj().Keys() {
		if !parts.T(k) {
			missing = append(missing, k)
		}
	}
	return missing
}
