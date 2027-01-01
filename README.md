# Gemini and AI Studio browser MCP servers

[Bahasa Indonesia](README.id.md)

Two local MCP servers that let an AI agent use the Google web apps you are already signed in to, through a small Chrome extension. No API key is needed.

| Server | Web app | What the agent can do |
| --- | --- | --- |
| [`gemini-browser`](packages/gemini-browser-mcp) | gemini.google.com | Chat, files, connectors, notebooks, Deep Research, images, video, music, Canvas |
| [`aistudio-browser`](packages/aistudio-browser-mcp) | aistudio.google.com | Playground with all run settings, text to speech, video, music |

```
Agent <-stdio-> MCP server <-WebSocket 127.0.0.1 + token-> Chrome extension <-> Google tab
```

The servers are independent. Install one or both.

> **Unofficial.** This project is not made or endorsed by Google. It automates the web pages, so it can break when Google changes them, and automated access may conflict with Google's terms. Read the terms that apply to your account and use it at your own risk. For production or high volume, use the Gemini API.

## Install

There are two versions of the servers. They have the same tools, settings and extensions, and the same tests check both.

| Version | You need | Choose it when |
| --- | --- | --- |
| **Program** (Go) | Nothing else: one file to download | You just want to use it |
| **Node** | Node.js 20 or newer | You already use Node, or want to change the code |

Both need Chrome 116 or newer, or another Chromium browser.

**1. Get the server**

*Program:* download the archive for your system from [Releases](https://github.com/soezyxstt/gemini-aistudio-browser-mcp/releases/latest) and unpack it to a folder that stays there. It holds `browser-mcp` and both extensions. The program is not code-signed. On macOS, run `xattr -dr com.apple.quarantine /PATH` on the folder if the system blocks it.

*Node:*

```sh
git clone https://github.com/soezyxstt/gemini-aistudio-browser-mcp.git
cd gemini-aistudio-browser-mcp
npm ci --prefix packages/gemini-browser-mcp
npm ci --prefix packages/aistudio-browser-mcp
```

**2. Load the extension**

Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the extension folder. Repeat this if you want both.

| | Program | Node |
| --- | --- | --- |
| Gemini | `gemini-extension` | `packages/gemini-browser-mcp/extension` |
| AI Studio | `aistudio-extension` | `packages/aistudio-browser-mcp/extension` |

Sign in to Gemini or AI Studio in that same browser profile. If this is not your default browser, set the `*_MCP_BROWSER` variable described below.

**3. Add the server to your agent**

Replace `/PATH` with the full path of the folder from step 1. On Windows, use forward slashes and add `.exe`: `C:/tools/browser-mcp/browser-mcp.exe`.

The examples use the program. For the Node version, use these instead:

| | `command` | `args` |
| --- | --- | --- |
| Gemini | `node` | `/PATH/packages/gemini-browser-mcp/src/index.js` |
| AI Studio | `node` | `/PATH/packages/aistudio-browser-mcp/src/index.js` |

<details open>
<summary><b>Claude Code</b></summary>

```sh
claude mcp add --scope user gemini-browser -- "/PATH/browser-mcp" gemini
claude mcp add --scope user aistudio-browser -- "/PATH/browser-mcp" aistudio
```

With Node:

```sh
claude mcp add --scope user gemini-browser -- node "/PATH/packages/gemini-browser-mcp/src/index.js"
claude mcp add --scope user aistudio-browser -- node "/PATH/packages/aistudio-browser-mcp/src/index.js"
```
</details>

<details>
<summary><b>Codex</b> (<code>~/.codex/config.toml</code>)</summary>

```toml
[mcp_servers.gemini-browser]
command = "/PATH/browser-mcp"
args = ["gemini"]
tool_timeout_sec = 90.0

[mcp_servers.aistudio-browser]
command = "/PATH/browser-mcp"
args = ["aistudio"]
tool_timeout_sec = 330.0
```
</details>

<details>
<summary><b>Gemini CLI, Antigravity and other clients that use <code>mcpServers</code></b></summary>

Gemini CLI reads `~/.gemini/settings.json`. In Antigravity, open the raw MCP config from its MCP settings.

```json
{
  "mcpServers": {
    "gemini-browser": { "command": "/PATH/browser-mcp", "args": ["gemini"] },
    "aistudio-browser": { "command": "/PATH/browser-mcp", "args": ["aistudio"] }
  }
}
```

Gemini CLI turns MCP servers off in folders you have not trusted.
</details>

**4. Try it**

Start a new agent session and ask: *"Connect to Gemini in my browser and ask it for three facts about octopuses."*

## Google accounts

There is nothing to configure for one account: the server uses the browser's default Google account.

If several accounts are signed in to the browser, ask the agent to connect with an email address, for example *"connect to Gemini as me@example.com"*. The server opens the signed-in accounts one at a time until the address matches. If none matches, nothing is sent.

## Optional settings

Set these as environment variables in your agent's MCP config. For AI Studio, replace the `GEMINI_` prefix with `AISTUDIO_`.

| Variable | Purpose |
| --- | --- |
| `GEMINI_MCP_BROWSER` | Path to the browser executable, if the extension is not in your default browser |
| `GEMINI_MCP_APP_URL` | Start address, for example `https://gemini.google.com/u/1/app` to use the second account by default |
| `GEMINI_MCP_ACCOUNTS` | Account positions the server may open when looking for an email, for example `0,1`. Others are never opened. Default: 0 to 5 |
| `GEMINI_MCP_FILE_ROOTS` | Folders files may be uploaded from, separated by `;` on Windows and `:` elsewhere. Default: any folder |
| `GEMINI_MCP_STATE_DIR` | Gemini only: folder for the records of background downloads. Default: `.gemini-browser-mcp` in your home folder |
| `GEMINI_MCP_SHOW_TABS` | Set to `0` to never bring the Google tab to the front. Some actions then fail in hidden tabs |

The extension keeps the agent's tabs in a separate browser window without focus, so the tab you are looking at does not change. Your browser can still come to the front briefly when an agent connects, because the first tab is opened through the operating system. Leave the agent window open and do not minimize it. If answers stall while it is completely covered, keep a corner of it visible.

## Privacy and safety

- The server listens only on `127.0.0.1`, on a random port, and accepts only its own extension with a one-time token.
- Your prompts and files go to Google, just as if you typed them. They are saved in your Gemini history or AI Studio's Drive folder.
- Chats that the agent did not create stay closed until you click **Allow** on a card in the page. Clicks made by scripts are ignored.
- Files that look like credentials (`.env`, `.ssh`, `*.pem` and similar) are refused.
- A prompt is sent at most once. An unsent draft of yours is never overwritten.

## Troubleshooting

- **Not connected:** check that the extension is enabled in the browser that opened, and that you are signed in there.
- **Nothing happens, or the answer is empty:** the agent's browser window must not be minimized. Google's pages pause in hidden windows.
- **Downloads do not start:** turn off "Ask where to save each file before downloading" and allow multiple downloads if the browser asks.
- **Something on the page is not found:** ask the agent to run `gemini_diagnose` or `aistudio_diagnose`. If elements are missing, Google changed the page; please open an issue with that output, after removing your email address.
- **After updating:** unpack the new release over the old folder, or run `git pull` and `npm ci` again. Then reload the extension in `chrome://extensions`, close old Google tabs and start a new agent session.

## Development

| Folder | Content |
| --- | --- |
| `packages/*/src` | Node servers; the reference for how the tools behave |
| `packages/*/extension` | Browser extensions, used by both versions |
| `packages/*/test` | Tests for both versions, with a simulated page. They never contact Google |
| `main.go`, `internal/` | Go program |

```sh
npm test                                              # in a package: tests the Node server
go build -o bin/browser-mcp . && go test ./...        # builds the program and runs its unit tests
BROWSER_MCP_BIN="$PWD/../../bin/browser-mcp" npm test # in a package: tests the program
```

Change behaviour in both versions. After changing a tool's schema or description in Node, run `node scripts/tool-schemas.mjs` to update the copy inside the program; a test fails if you forget. Page selectors live in the `SEL` object of each `extension/content.js`. Code comments in `packages/` and test names are currently in Indonesian.

To release, set the same version in both `package.json` and `manifest.json` files, then push a tag such as `v1.0.0`.

## License

[MIT](LICENSE)
