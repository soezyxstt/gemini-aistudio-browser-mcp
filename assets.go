package main

import _ "embed"

// Both servers check that the extension has the same version as they do.
var (
	//go:embed packages/gemini-browser-mcp/extension/manifest.json
	geminiManifest []byte
	//go:embed packages/aistudio-browser-mcp/extension/manifest.json
	studioManifest []byte
	//go:embed packages/aistudio-browser-mcp/docs/voice-guide.md
	voiceGuide string
)
