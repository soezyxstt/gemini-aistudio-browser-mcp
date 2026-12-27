// Package bridge is the loopback WebSocket between this server and the browser extension.
package bridge

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

const (
	maxMessage = 16 << 20
	replaced   = websocket.StatusCode(4000)
)

// Bridge accepts only tabs of our own extension that present a known token.
type Bridge struct {
	Port    int
	product string // "Gemini" or "AI Studio", for messages
	open    string // the tool that connects
	origin  string
	server  *http.Server

	mu       sync.Mutex
	channels map[string]*Channel
}

func Start(product, openTool, extensionID string) (*Bridge, error) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	b := &Bridge{
		Port: l.Addr().(*net.TCPAddr).Port, product: product, open: openTool,
		origin: "chrome-extension://" + extensionID, channels: map[string]*Channel{},
	}
	b.server = &http.Server{Handler: b, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = b.server.Serve(l) }()
	return b, nil
}

// Stop ends every connection at once.
func (b *Bridge) Stop() {
	_ = b.server.Close()
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, c := range b.channels {
		c.mu.Lock()
		if c.conn != nil {
			_ = c.conn.CloseNow()
		}
		c.mu.Unlock()
	}
}

// Channel returns the connection slot of a named tab, creating it when needed.
func (b *Bridge) Channel(name string) *Channel {
	b.mu.Lock()
	defer b.mu.Unlock()
	c := b.channels[name]
	if c == nil {
		raw := make([]byte, 24)
		_, _ = rand.Read(raw) // never fails
		c = &Channel{bridge: b, Token: base64.RawURLEncoding.EncodeToString(raw), pending: map[int64]*call{}}
		b.channels[name] = c
	}
	return c
}

func (b *Bridge) find(token string) *Channel {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, c := range b.channels {
		if subtle.ConstantTimeCompare([]byte(c.Token), []byte(token)) == 1 {
			return c
		}
	}
	return nil
}

func (b *Bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c := b.find(r.URL.Query().Get("token"))
	if r.Header.Get("Origin") != b.origin || c == nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	// The exact origin was checked above; the library would only compare it with the host.
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	ws.SetReadLimit(maxMessage)
	c.serve(ws)
}

type answer struct {
	value js.V
	err   string
}

type call struct{ done chan answer }

// outbox holds commands on their way to one connection. A command that is given up on may
// stay in it, so it has room for far more than the tabs can have open at once.
const outbox = 256

// Channel is the connection to one browser tab. Each tab has its own token.
type Channel struct {
	Token  string
	bridge *Bridge

	mu      sync.Mutex
	conn    *websocket.Conn
	out     chan []byte // written to conn in order
	nextID  int64
	pending map[int64]*call
	waiting []chan struct{}
}

func (c *Channel) Connected() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.conn != nil
}

// serve reads from a new connection until it ends. The newest connection wins, so that a
// reconnect is not held up by an old socket.
func (c *Channel) serve(ws *websocket.Conn) {
	c.mu.Lock()
	old := c.conn
	c.conn, c.out = ws, make(chan []byte, outbox)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go send(ctx, ws, c.out)
	c.rejectAll("The " + c.bridge.product + " tab was replaced by a new connection.")
	for _, w := range c.waiting {
		close(w)
	}
	c.waiting = nil
	c.mu.Unlock()
	if old != nil {
		go old.Close(replaced, "replaced")
	}

	for {
		_, data, err := ws.Read(context.Background())
		if err != nil {
			break
		}
		msg, err := js.Parse(data)
		id, ok := msg.Get("id").X.(float64)
		if err != nil || !ok {
			continue // for example a keep-alive ping
		}
		c.mu.Lock()
		p := c.pending[int64(id)]
		delete(c.pending, int64(id))
		c.mu.Unlock()
		if p == nil {
			continue
		}
		if e := msg.Get("error"); e.Truthy() {
			p.done <- answer{err: js.String(e)}
		} else {
			p.done <- answer{value: msg.Get("result")}
		}
	}
	_ = ws.CloseNow()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == ws {
		c.conn = nil
		c.rejectAll("The " + c.bridge.product + " tab disconnected.")
	}
}

func send(ctx context.Context, ws *websocket.Conn, out <-chan []byte) {
	for {
		select {
		case data := <-out:
			if ws.Write(ctx, websocket.MessageText, data) != nil {
				return
			}
		case <-ctx.Done():
			return
		}
	}
}

// rejectAll fails every running call. c.mu must be held.
func (c *Channel) rejectAll(reason string) {
	for id, p := range c.pending {
		p.done <- answer{err: reason}
		delete(c.pending, id)
	}
}

// Drop lets go of an old tab that could not be closed, before its replacement opens.
func (c *Channel) Drop() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == nil {
		return
	}
	go c.conn.Close(replaced, "replaced")
	c.conn = nil
	c.rejectAll("The tab was replaced.")
}

// WaitForConnection waits on the js loop until the tab connects.
func (c *Channel) WaitForConnection(d time.Duration) bool {
	c.mu.Lock()
	if c.conn != nil {
		c.mu.Unlock()
		return true
	}
	ready := make(chan struct{})
	c.waiting = append(c.waiting, ready)
	c.mu.Unlock()
	ok := false
	js.Await(func() {
		select {
		case <-ready:
			ok = true
		case <-time.After(d):
		}
	})
	return ok
}

// Call sends a command to the tab and waits on the js loop for its result. It fails when
// the tab reports an error, disconnects, or does not answer in time (10 seconds by default).
func (c *Channel) Call(method string, params js.P, timeout ...time.Duration) js.V {
	limit := 10 * time.Second
	if len(timeout) > 0 {
		limit = timeout[0]
	}
	if params == nil {
		params = js.P{}
	}
	c.mu.Lock()
	if c.conn == nil {
		c.mu.Unlock()
		js.Fail("%s is not connected. Call %s first.", c.bridge.product, c.bridge.open)
	}
	c.nextID++
	id := c.nextID
	p := &call{done: make(chan answer, 1)}
	c.pending[id] = p
	// Queued before the loop is released, so that commands arrive in the order of the calls.
	select {
	case c.out <- []byte(js.JSON(js.P{"id": float64(id), "method": method, "params": params})):
	default: // the connection is stuck; the call below times out
	}
	c.mu.Unlock()

	var a answer
	js.Await(func() {
		timer := time.NewTimer(limit)
		defer timer.Stop()
		select {
		case a = <-p.done:
		case <-timer.C:
			c.mu.Lock()
			delete(c.pending, id)
			c.mu.Unlock()
			a.err = "The " + c.bridge.product + ` page did not respond to the command "` + method + `".`
		}
	})
	if a.err != "" {
		js.Fail("%s", a.err)
	}
	return a.value
}
