# aistudio-browser-mcp

Local MCP server that connects an agent to Google AI Studio (Playground, Audio, Video) in your browser. For installation, accounts and settings, see the [main README](../../README.md).

## Tools

| Tool | Purpose |
| --- | --- |
| `open_aistudio_browser_connection` | Open an AI Studio tab and connect it; optional `account` email |
| `aistudio_status` | Page, model, chat, dialog and account of each tab |
| `aistudio_diagnose` | Check the extension version and page elements |
| `aistudio_list_models`, `aistudio_set_model` | Models per area, with paid ones marked; change the model |
| `aistudio_get_settings`, `aistudio_set_settings` | Read every setting (value, choices, range) and change it with verification |
| `aistudio_new_chat` | Blank page for an area or model |
| `aistudio_ask` | Playground prompt: model, settings, files, system instructions |
| `aistudio_get_response`, `aistudio_stop` | Wait for or read the last result; stop a run |
| `aistudio_close_tab` | Close a tab that is no longer needed (`all` for every tab) |
| `aistudio_generate_speech` | Text to speech with one or two speakers, saved to a file |
| `aistudio_list_voices` | Search voices and read the tag list |
| `aistudio_voice_guide` | Guide to voices and expression, from [docs/voice-guide.md](docs/voice-guide.md) |
| `aistudio_generate_video` | Video: ratio, duration, resolution, task type, reference files |
| `aistudio_generate_music` | Lyria music |
| `aistudio_download` | Download audio, video, images or code blocks from the last result |
| `aistudio_list_chats`, `aistudio_open_chat`, `aistudio_read_chat` | Chats of this session; older chats need permission |

## Settings

Setting names are the labels on the page, ignoring case, spaces and underscores.

```json
{ "Temperature": 0.4, "Top P": 0.9, "Output length": 2048, "Thinking level": "High", "Media resolution": "Low",
  "Code execution": true, "URL context": true, "Grounding with Google Search": false, "Stop sequences": ["END"],
  "System instructions": "Answer briefly.", "Structured outputs": { "type": "object", "properties": {} },
  "Function calling": [], "Safety settings": { "Harassment": "Block some" } }
```

Each setting is read back before Run. If one fails, nothing is sent; settings that were already changed are not reverted.

AI Studio stores system instructions in the browser. This server only uses one entry titled "Agent MCP" and overwrites it each time. Your own entries are not touched.

## Billing protection

Paid models are refused. If an API key is selected on the page, nothing is sent. Consent, Drive permission and billing dialogs are reported to you and never accepted.

## Notes and limits

- The AI Studio page must be in English.
- AI Studio does not render answers in hidden tabs, so its tab is shown briefly when an answer is ready.
- `status: incomplete` on audio means its completeness could not be confirmed. Call `aistudio_download` again instead of generating again.
- The page alternates two speakers automatically, so consecutive turns from the same speaker are merged.
- `lyria-3.5` and `lyria-3-clip-preview` show no prompt box on the page and are reported as unusable.
- Image downloads have not been tested on the real page.
- Not supported: Live, agents, Decisions, Build, chat history, New voice/Remix, and input from Drive, YouTube or the camera.
- At most 4 tabs, 10 files per prompt, 100 MB per file.
