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
| `gemini_open_chat`, `gemini_read_chat` | Open or read a chat, including older messages that load while scrolling. Each reply shows its number and the position of its media; chats from outside the session need permission. `gemini_read_chat` can also return given `turns` or `search` the chat |
| `gemini_export_chat` | Save the whole open chat to a new Markdown file and return a short summary and turn list |
| `gemini_list_capabilities` | Connectors, skills, tools and models; `query` to search |
| `gemini_set_model`, `gemini_set_mode` | Change model and thinking level; switch between Chat and Task |
| `gemini_usage` | Usage limits and reset times |
| `gemini_download` | Download video, music, images and Canvas files from the last answer, or from others with `reply`, `all_replies` and `position`. `background`, `job` and `resume` for long downloads |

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

Each file line of the result ends with its place, for example `image: /home/me/images/reply-1_pos-2_map.jpg | reply 1, position 2`. Without `reply` it says `latest reply`.

### File names

Gemini can give different images the same file name. With `output_dir`, files are therefore named `reply-<reply>_pos-<position>_<name>.<ext>`:

- `<name>` is the file name written next to the result in the chat. It is used only when the pattern is clear: every result of that kind in the reply has exactly one file name, all above or all below it. Otherwise it is left out.
- `<ext>` follows the content of the file, even if the chat says `.png` and the file is a JPEG.
- If the chat is too long to load completely, `latest` replaces `reply-<reply>`.
- An existing file is never overwritten; the new one gets ` (1)`.

`mapping.json` in the same folder lists `file`, `reply`, `position`, `kind`, `caption` and `sha256`. New files are added to an existing list. If a `mapping.json` with other content is there, it is left alone and `mapping (1).json` is used. Without `output_dir`, files stay in the browser's download folder under Gemini's names.

### Background downloads

```json
{ "all_replies": true, "kinds": ["image"], "output_dir": "/home/me/images", "background": true }
{ "job": "dl-1a2b3c4d" }
{ "job": "dl-1a2b3c4d", "resume": true }
```

The first call returns a job id at once. The second shows progress, such as `7 of 18 saved, 1 failed`. The third continues a job that failed, was stopped or was interrupted, and fetches only files that are missing. `gemini_stop` ends a running job after the current file.

- The tab stays busy until the job ends. Use another `tab` for other work.
- A download stops when its server stops, usually at the end of the agent session. The job's record survives: its chat, settings, and which files were saved. It can be resumed about 20 seconds later, from any session on the same computer. Records are kept for 30 days in `~/.gemini-browser-mcp/jobs` and contain chat ids and file paths, but no chat text.
- Permission to open a chat does not survive a restart. Resuming a job for an older chat shows you the same **Allow** card as `gemini_open_chat`.

### Timing

Downloads end with a line such as `timing: ... per file, average of 9: show tab 0.3 s, open menu 0.5 s, Gemini prepares file 17.9 s, browser transfer 0.3 s, save 0.0 s`. It shows which step is slow.

### Long chats

```json
{ "turns": "12-15" }
{ "search": "invoice", "turns": "1-40" }
{ "path": "/home/me/notes/chat.md" }
```

The first two are for `gemini_read_chat`, the last for `gemini_export_chat`. A turn is one message, from you or Gemini, counted from the start of the chat. Searching returns short snippets with turn numbers.

## Notes and limits

- Give each parallel chat its own `tab` name, up to 4 tabs. One tab handles one prompt at a time.
- `temporary: true` uses a temporary chat that is not saved in your history.
- For a Drive file, put its link in the prompt and mention `Google Drive`. The Drive file picker is not supported.
- Connectors must already be connected in Gemini. You approve confirmation cards yourself in the tab.
- At most 10 files per prompt, 100 MB each. Gemini's own limits may be lower.
- Gemini ignores clicks in hidden tabs, so its tab is shown briefly while sending, reading and downloading. The browser then returns to your previous tab.
- Saving one image can take about 20 seconds. For many images, use `background`, so that the call ends before your agent's tool timeout. One call for all replies is faster than one call per reply, because each call loads the chat again.
- Gemini starts downloads with a script, and browsers hold back the second one until you answer a prompt. When the agent asks for a download, the extension saves the file with its own download permission instead. Browser settings are not changed.
- The video and music selectors are the least tested on the real page.
