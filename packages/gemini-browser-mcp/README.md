# gemini-browser-mcp

Local MCP server that connects an agent to the Gemini tab in your browser. For installation, accounts and settings, see the [main README](../../README.md).

## Tools

| Tool | Purpose |
| --- | --- |
| `open_gemini_browser_connection` | Open a Gemini tab and connect it; optional `account` email |
| `gemini_status` | Connection, account, model, mode and chat of each tab |
| `gemini_diagnose` | Check the extension version and page elements that are no longer recognized |
| `gemini_new_chat` | Start a new chat |
| `gemini_ask` | Send a prompt and return the answer as Markdown. Optional: `mode`, `files`, `mentions` (connectors, skills, styles), `tool`, `options` (ratio, format, resolution, duration, genre), `notebooks`, `temporary`, `tab` |
| `gemini_generate_media` | Create an image, video or music and save it in one call |
| `gemini_get_response` | Wait for or read the last answer |
| `gemini_stop` | Stop a running answer, task or research |
| `gemini_close_tab` | Close a tab that is no longer needed (`all` for every tab) |
| `gemini_list_chats` | Chats of this session; `scope: history` searches older chats (needs permission) |
| `gemini_open_chat`, `gemini_read_chat` | Open or read a chat, including older messages that load while scrolling. Each reply shows its number and the position of its media; chats from outside the session need permission |
| `gemini_list_capabilities` | Connectors, skills, tools and models; `query` to search |
| `gemini_set_model`, `gemini_set_mode` | Change model and thinking level; switch between Chat and Task |
| `gemini_usage` | Usage limits and reset times |
| `gemini_download` | Download video, music, images and Canvas files from the last answer, or from others with `reply`, `all_replies` and `position` |

```json
{ "prompt": "Summarize this report and find related documents",
  "files": ["/home/me/report.pdf"],
  "mentions": ["Google Drive"] }
```

`gemini_download` takes the numbers that `gemini_read_chat` shows, such as `[gemini] reply 1 | media: 1 image, 2 image`:

```json
{ "reply": 1, "kinds": ["image"], "output_dir": "/home/me/images" }
{ "reply": 1, "position": 2 }
{ "all_replies": true, "kinds": ["image"] }
```

Each result line ends with its place, for example `image: /home/me/images/a.png | reply 1, position 2`. Without `reply` it says `latest reply`. Use this to match files, because Gemini can give different images the same file name.

## Notes and limits

- Give each parallel chat its own `tab` name, up to 4 tabs. One tab handles one prompt at a time.
- `temporary: true` uses a temporary chat that is not saved in your history.
- For a Drive file, put its link in the prompt and mention `Google Drive`. The Drive file picker is not supported.
- Connectors must already be connected in Gemini. You approve confirmation cards yourself in the tab.
- At most 10 files per prompt, 100 MB each. Gemini's own limits may be lower.
- Gemini ignores clicks in hidden tabs, so its tab is shown briefly while sending, reading and downloading. The browser then returns to your previous tab.
- Saving one image can take about 20 seconds. For many images, make one call per reply, or use `position`, so that the call ends before your agent's tool timeout.
- Gemini starts downloads with a script, and browsers hold back the second one until you answer a prompt. When the agent asks for a download, the extension saves the file with its own download permission instead. Browser settings are not changed.
- The video and music selectors are the least tested on the real page.
