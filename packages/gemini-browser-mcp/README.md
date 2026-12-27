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
| `gemini_open_chat`, `gemini_read_chat` | Open or read a chat; chats from outside the session need permission |
| `gemini_list_capabilities` | Connectors, skills, tools and models; `query` to search |
| `gemini_set_model`, `gemini_set_mode` | Change model and thinking level; switch between Chat and Task |
| `gemini_usage` | Usage limits and reset times |
| `gemini_download` | Download video, music, images and Canvas files from the last answer |

```json
{ "prompt": "Summarize this report and find related documents",
  "files": ["/home/me/report.pdf"],
  "mentions": ["Google Drive"] }
```

## Notes and limits

- Give each parallel chat its own `tab` name, up to 4 tabs. One tab handles one prompt at a time.
- `temporary: true` uses a temporary chat that is not saved in your history.
- For a Drive file, put its link in the prompt and mention `Google Drive`. The Drive file picker is not supported.
- Connectors must already be connected in Gemini. You approve confirmation cards yourself in the tab.
- At most 10 files per prompt, 100 MB each. Gemini's own limits may be lower.
- Gemini ignores clicks in hidden tabs, so its tab is shown briefly while sending, reading and downloading. The browser then returns to your previous tab.
- The video and music selectors are the least tested on the real page.
