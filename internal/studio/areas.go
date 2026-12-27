package studio

import (
	"regexp"
	"strings"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

// The parts of AI Studio that are supported, with their default model.
var defaultModel = map[string]string{
	"speech": "gemini-3.8-flash-tts",
	"video":  "gemini-omni-1.2-flash",
	"music":  "lyria-4",
}

var (
	speechModel = regexp.MustCompile(`-tts\b`)
	videoModel  = regexp.MustCompile(`omni|^veo`)
	otherModel  = regexp.MustCompile(`live|genie|decision|transcribe|robotics|antigravity|deep-research`)
)

func areaOf(model string) string {
	switch {
	case speechModel.MatchString(model):
		return "speech"
	case strings.HasPrefix(model, "lyria"):
		return "music"
	case videoModel.MatchString(model):
		return "video"
	case otherModel.MatchString(model):
		return "unsupported"
	}
	return "chat"
}

// pageOf: video uses the same page as the Playground.
func pageOf(area string) string {
	if area == "video" {
		return "chat"
	}
	return area
}

var alias = map[string]string{
	"maxoutputtokens": "outputlength", "maxtokens": "outputlength", "stopsequence": "stopsequences", "stop": "stopsequences",
	"systeminstruction": "systeminstructions", "googlesearch": "groundingwithgooglesearch", "googlemaps": "groundingwithgooglemaps",
	"duration": "videoduration", "fps": "framerate", "thinking": "thinkinglevel", "safety": "safetysettings",
	"functiondeclarations": "functioncalling", "jsonschema": "structuredoutputs", "structuredoutput": "structuredoutputs",
}

func settingKey(name string) string {
	key := js.Norm(name)
	if a := alias[key]; a != "" {
		return a
	}
	return key
}
