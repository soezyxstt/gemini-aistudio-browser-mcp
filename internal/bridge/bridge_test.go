package bridge

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

func connect(t *testing.T, b *Bridge, token string) *websocket.Conn {
	t.Helper()
	ws, _, err := websocket.Dial(t.Context(), fmt.Sprintf("ws://127.0.0.1:%d/?token=%s", b.Port, token),
		&websocket.DialOptions{HTTPHeader: http.Header{"Origin": {b.origin}}})
	if err != nil {
		t.Fatal(err)
	}
	return ws
}

func TestCommandsArriveInOrder(t *testing.T) {
	b, err := Start("Test", "open", "id")
	if err != nil {
		t.Fatal(err)
	}
	defer b.Stop()
	c := b.Channel("main")
	ws := connect(t, b, c.Token)
	js.Enter(func() { c.WaitForConnection(5 * time.Second) })

	const n = 100
	done := make(chan float64, n)
	for i := range n {
		js.Go(func() { done <- c.Call("x", js.P{"i": i}).Num() })
	}
	for i := range n {
		_, data, err := ws.Read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		msg, _ := js.Parse(data)
		if got := msg.Get("params").N("i"); got != float64(i) {
			t.Fatalf("command %d arrived as number %d", int(got), i)
		}
		reply := js.JSON(js.P{"id": msg.Get("id"), "result": float64(i)})
		if err := ws.Write(t.Context(), websocket.MessageText, []byte(reply)); err != nil {
			t.Fatal(err)
		}
	}
	for range n {
		<-done
	}
}

func TestNewestConnectionWins(t *testing.T) {
	b, err := Start("Test", "open", "id")
	if err != nil {
		t.Fatal(err)
	}
	defer b.Stop()
	c := b.Channel("main")
	old := connect(t, b, c.Token)
	js.Enter(func() { c.WaitForConnection(5 * time.Second) })
	failed := make(chan error, 1)
	js.Go(func() { failed <- js.Try(func() { c.Call("x", nil) }) })
	if _, _, err := old.Read(t.Context()); err != nil {
		t.Fatal(err)
	}
	connect(t, b, c.Token)
	if err := <-failed; err == nil || err.Error() != "The Test tab was replaced by a new connection." {
		t.Errorf("got %v", err)
	}
	if _, _, err := old.Read(context.Background()); websocket.CloseStatus(err) != replaced {
		t.Errorf("the old connection ended with %v", err)
	}
	if !c.Connected() {
		t.Error("the new connection was dropped")
	}
}
