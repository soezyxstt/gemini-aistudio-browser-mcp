// Package mcp is a small Model Context Protocol server over stdio: tools and progress only.
package mcp

import (
	"bufio"
	"errors"
	"io"
	"slices"
	"strings"
	"sync"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

// Newest first. An unknown version from the client is answered with the newest.
var versions = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"}

// Result is what a tool returns: one text, possibly marked as an error.
type Result struct {
	Text    string
	IsError bool
}

func Text(text string) Result { return Result{Text: text} }

func Error(text string) Result { return Result{Text: text, IsError: true} }

// Progress reports a step of a running call. It is a no-op when the client did not ask for it.
type Progress func(message string)

// Handler runs a tool on the js loop. It may fail with js.Fail.
type Handler func(args js.V, progress Progress) Result

type Server struct {
	// Definition is the generated file with instructions and tools, shared with the Node server.
	Definition js.V
	Name       string
	Version    string
	Handlers   map[string]Handler

	mu        sync.Mutex
	out       io.Writer
	cancelled map[string]bool // running calls: id -> cancelled
}

// Serve answers requests until in ends.
func (s *Server) Serve(in io.Reader, out io.Writer) error {
	s.out, s.cancelled = out, map[string]bool{}
	r := bufio.NewReader(in)
	for {
		line, err := r.ReadBytes('\n')
		if len(strings.TrimSpace(string(line))) > 0 {
			if msg, bad := js.Parse(line); bad != nil {
				js.Log("Ignored a message that is not JSON")
			} else {
				s.receive(msg)
			}
		}
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func (s *Server) receive(msg js.V) {
	method, params := msg.S("method"), msg.Get("params")
	if method == "" {
		return // a response; this server sends no requests
	}
	if !msg.Has("id") {
		if method == "notifications/cancelled" {
			key := js.JSON(params.Get("requestId"))
			s.mu.Lock()
			if _, running := s.cancelled[key]; running {
				s.cancelled[key] = true
			}
			s.mu.Unlock()
		}
		return
	}
	id := msg.Get("id")
	switch method {
	case "initialize":
		version := params.S("protocolVersion")
		if !slices.Contains(versions, version) {
			version = versions[0]
		}
		s.reply(id, js.NewObj(
			"protocolVersion", version,
			"capabilities", js.NewObj("tools", js.NewObj("listChanged", true)),
			"serverInfo", js.NewObj("name", s.Name, "version", s.Version),
			"instructions", s.Definition.Get("instructions"),
		))
	case "ping":
		s.reply(id, js.NewObj())
	case "tools/list":
		s.reply(id, js.NewObj("tools", s.Definition.Get("tools")))
	case "tools/call":
		key := js.JSON(id)
		s.mu.Lock()
		s.cancelled[key] = false
		s.mu.Unlock()
		js.Go(func() { // calls start in the order in which they arrived
			r := s.run(params)
			s.mu.Lock()
			dropped := s.cancelled[key]
			delete(s.cancelled, key)
			s.mu.Unlock()
			if dropped {
				return
			}
			s.reply(id, js.NewObj(
				"content", []any{js.NewObj("type", "text", "text", r.Text)},
				"isError", r.IsError,
			))
		})
	default:
		s.send(js.NewObj("jsonrpc", "2.0", "id", id, "error", js.NewObj("code", -32601, "message", "Method not found")))
	}
}

func (s *Server) run(params js.V) (r Result) {
	name := params.S("name")
	var tool js.V
	for _, t := range s.Definition.L("tools") {
		if t.S("name") == name {
			tool = t
		}
	}
	handler := s.Handlers[name]
	if handler == nil || tool.IsNull() {
		return Error("MCP error -32602: Tool " + name + " not found")
	}
	given := params.Get("arguments").X
	if given == nil {
		given = js.NewObj()
	}
	var bad []string
	args := check(tool.Get("inputSchema"), given, "", &bad)
	if len(bad) > 0 {
		return Invalid(name, strings.Join(bad, "\n"))
	}
	if err := js.Try(func() { r = handler(js.V{X: args}, s.progress(params)) }); err != nil {
		return Error(err.Error())
	}
	return r
}

// Invalid reports arguments that do not fit the tool.
func Invalid(tool, problem string) Result {
	return Error("MCP error -32602: Input validation error: Invalid arguments for tool " + tool + ": " + problem)
}

func (s *Server) progress(params js.V) Progress {
	token := params.Get("_meta").Get("progressToken")
	if token.IsNull() {
		return func(string) {}
	}
	n := 0
	return func(message string) {
		n++
		s.Notify("notifications/progress", js.NewObj("progressToken", token, "progress", n, "message", message))
	}
}

func (s *Server) Notify(method string, params *js.Obj) {
	s.send(js.NewObj("jsonrpc", "2.0", "method", method, "params", params))
}

func (s *Server) reply(id js.V, result *js.Obj) {
	s.send(js.NewObj("jsonrpc", "2.0", "id", id, "result", result))
}

func (s *Server) send(msg *js.Obj) {
	line := js.JSON(msg) + "\n"
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := io.WriteString(s.out, line); err != nil {
		js.Log("Could not write to stdout: %v", err)
	}
}
