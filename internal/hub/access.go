package hub

import (
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/bridge"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

// Access decides which chats the agent may touch. Chats created in this session are free;
// others need the user's approval in the browser. It lasts as long as the server runs.
type Access struct {
	allowed map[string]bool
	created *js.Obj // id -> last known title, or null
	history bool
}

func NewAccess() *Access { return &Access{allowed: map[string]bool{}, created: js.NewObj()} }

// AddCreated records a chat of this session. An empty title keeps the one known before.
func (a *Access) AddCreated(id, title string) {
	a.allowed[id] = true
	if title != "" {
		a.created.Set(id, title)
	} else if !a.created.Has(id) {
		a.created.Set(id, nil)
	}
}

func (a *Access) Created() *js.Obj { return a.created }

func (a *Access) IsAllowed(id string) bool { return a.allowed[id] }

func (a *Access) IsCreated(id string) bool { return a.created.Has(id) }

func (a *Access) RequireChat(c *bridge.Channel, id string) {
	if a.allowed[id] {
		return
	}
	if !ask(c, js.P{"kind": "chat", "id": id}) {
		js.Fail("The user did not allow access to this older chat. Do not try again unless the user asks.")
	}
	a.allowed[id] = true
}

func (a *Access) RequireHistory(c *bridge.Channel) {
	if a.history {
		return
	}
	if !ask(c, js.P{"kind": "history"}) {
		js.Fail("The user did not allow searching the chat history. Do not try again unless the user asks.")
	}
	a.history = true
}

func ask(c *bridge.Channel, what js.P) bool {
	c.Call("focusTab", nil)
	return c.Call("approve", what, 70*time.Second).Truthy()
}
