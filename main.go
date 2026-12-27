// Command browser-mcp connects AI agents to the Gemini or Google AI Studio web app that the
// user is signed in to. It is the same server as the Node packages in packages/, as one
// program without a runtime.
package main

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/bridge"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/gemini"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/hub"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/studio"
)

const usage = `Usage: browser-mcp gemini | aistudio

Runs an MCP server on stdin and stdout. Add it to your MCP client; do not start it by hand.
Setup and settings: https://github.com/soezyxstt/gemini-aistudio-browser-mcp`

type service struct {
	name, product, env, site, app, openTool, extensionID string
	definition, manifest                                 []byte
}

var services = map[string]service{
	"gemini": {
		name: "gemini-browser-mcp", product: "Gemini", env: "GEMINI_MCP_",
		site: "gemini.google.com", app: "https://gemini.google.com/app",
		openTool: "open_gemini_browser_connection", extensionID: "pjjiafakigmnfokclpepioaighnaeena",
		definition: gemini.Definition, manifest: geminiManifest,
	},
	"aistudio": {
		name: "aistudio-browser-mcp", product: "AI Studio", env: "AISTUDIO_MCP_",
		site: "aistudio.google.com", app: "https://aistudio.google.com/prompts/new_chat",
		openTool: "open_aistudio_browser_connection", extensionID: "bicoakmifffekaablhnihncaibhhpbco",
		definition: studio.Definition, manifest: studioManifest,
	},
}

func main() {
	arg := ""
	if len(os.Args) == 2 {
		arg = os.Args[1]
	}
	switch arg {
	case "-h", "--help", "help":
		fmt.Println(usage)
		return
	case "-v", "--version", "version":
		fmt.Println(version(geminiManifest))
		return
	}
	s, ok := services[arg]
	if !ok {
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
	if err := run(s); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(s service) error {
	appURL, err := s.appURL()
	if err != nil {
		return err
	}
	accounts, err := s.accounts()
	if err != nil {
		return err
	}
	test, err := testHook()
	if err != nil {
		return err
	}
	definition, err := js.Parse(s.definition)
	if err != nil {
		return err
	}
	b, err := bridge.Start(s.product, s.openTool, s.extensionID)
	if err != nil {
		return err
	}
	defer b.Stop()

	server := &mcp.Server{Definition: definition, Name: s.name, Version: version(s.manifest)}
	config := hub.Config{
		Product: s.product, Version: server.Version, Bridge: b, AppURL: appURL, Accounts: accounts,
		Connect: test.duration("connectMs", time.Minute), OpenURL: s.openURL,
	}
	if test.T("notifyURL") {
		config.OpenURL = func(address string) error {
			server.Notify("test/openUrl", js.NewObj("url", address))
			return nil
		}
	}
	showTabs := os.Getenv(s.env+"SHOW_TABS") != "0"
	if s.product == "Gemini" {
		t := gemini.DefaultTiming()
		server.Handlers = gemini.Handlers(config, gemini.Timing{
			Poll: test.duration("pollMs", t.Poll), DownloadStart: test.duration("downloadStartMs", t.DownloadStart),
			Confirm: test.duration("confirmMs", t.Confirm), Ready: test.duration("readyMs", t.Ready), Peek: test.duration("peekMs", t.Peek),
		}, showTabs)
	} else {
		t := studio.DefaultTiming()
		server.Handlers = studio.Handlers(config, studio.Timing{
			Poll: test.duration("pollMs", t.Poll), DownloadStart: test.duration("downloadStartMs", t.DownloadStart),
			Confirm: test.duration("confirmMs", t.Confirm), Step: test.duration("stepMs", t.Step), Render: test.duration("renderMs", t.Render),
			Media: test.duration("mediaMs", t.Media), AudioCheck: test.duration("audioCheckMs", t.AudioCheck), Page: test.duration("pageMs", t.Page),
		}, showTabs, voiceGuide)
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	done := make(chan error, 1)
	go func() { done <- server.Serve(os.Stdin, os.Stdout) }()
	select {
	case <-stop:
		return nil
	case err := <-done:
		return err
	}
}

func version(manifest []byte) string {
	m, _ := js.Parse(manifest)
	return m.S("version")
}

func (s service) appURL() (*url.URL, error) {
	address := s.app
	if v := os.Getenv(s.env + "APP_URL"); v != "" {
		address = v
	}
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "https" || u.Host != s.site || u.User != nil {
		return nil, errors.New(s.env + "APP_URL must be on https://" + s.site)
	}
	return u, nil
}

var digit = regexp.MustCompile(`^\d$`)

// accounts are the account numbers that may be opened when looking for an email.
func (s service) accounts() ([]int, error) {
	list := os.Getenv(s.env + "ACCOUNTS")
	if list == "" {
		return []int{0, 1, 2, 3, 4, 5}, nil
	}
	var out []int
	for _, n := range strings.Split(list, ",") {
		n = strings.TrimSpace(n)
		if !digit.MatchString(n) {
			return nil, errors.New(s.env + "ACCOUNTS must be account numbers separated by commas, for example 0,1")
		}
		out = append(out, int(n[0]-'0'))
	}
	return out, nil
}

func (s service) openURL(address string) error {
	var cmd *exec.Cmd
	switch browser := os.Getenv(s.env + "BROWSER"); {
	case browser != "":
		cmd = exec.Command(browser, address)
	case runtime.GOOS == "windows":
		cmd = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", address)
	case runtime.GOOS == "darwin":
		cmd = exec.Command("open", address)
	default:
		cmd = exec.Command("xdg-open", address)
	}
	cmd.SysProcAttr = detached() // the browser must outlive this server
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("Could not open the browser: %w", err) //nolint:staticcheck // shown to the user as is
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// hook holds the settings that the shared tests use: shorter waits, and the URL of a new
// tab as a notification instead of a real browser.
type hook struct{ js.V }

func testHook() (hook, error) {
	text := os.Getenv("BROWSER_MCP_TEST")
	if text == "" {
		return hook{}, nil
	}
	v, err := js.Parse([]byte(text))
	return hook{v}, err
}

func (h hook) duration(name string, normal time.Duration) time.Duration {
	if !h.Has(name) {
		return normal
	}
	return time.Duration(h.N(name) * float64(time.Millisecond))
}
