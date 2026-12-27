package studio

import (
	"encoding/binary"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/hub"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/mcp"
)

// Fast speech is about 25 characters per second; more than this means the audio was cut off.
const maxCharsPerSecond = 35

type target struct {
	kind  string
	index int
}

// download saves the last result. One failed file does not stop the others.
func (s *Studio) download(kinds []string, format, outputDir string, wait time.Duration, progress mcp.Progress) (saved []hub.Saved) {
	s.exclusive(func() {
		hub.RequireAbsolute(outputDir)
		s.authorize()
		if len(kinds) == 0 {
			kinds = []string{"image", "video", "audio"}
		}
		end := time.Now().Add(wait)
		var targets []target
		size := ""
		since := time.Now()
		for {
			r := s.call("read", nil)
			targets = nil
			audio := false
			for i, kind := range r.Get("files").Strings() {
				if slices.Contains(kinds, kind) {
					targets = append(targets, target{kind, i})
					audio = audio || kind == "audio"
				}
			}
			if now := js.String(r.Get("mediaSize")); now != size {
				size = now
				since = time.Now()
			}
			// Audio can still grow for some seconds after the Run button is back.
			settling := audio && time.Since(since) < s.timing.Media
			if len(targets) > 0 && !r.T("generating") {
				if !settling {
					break
				}
			} else if !time.Now().Before(end) {
				break
			}
			progress("Waiting for a result from AI Studio")
			js.Sleep(s.timing.Poll)
		}
		if len(targets) == 0 {
			js.Fail("No %s to download from the last result yet.", strings.Join(kinds, "/"))
		}
		hub.OutputDir(outputDir)
		for _, t := range targets {
			f := hub.Saved{Kind: t.kind}
			if err := js.Try(func() {
				if t.kind == "audio" {
					f.Path, f.Warning = s.downloadAudio(t, format, progress)
				} else {
					downloads.Run(func() { f.Path = s.downloadOne(t, false, format, progress) })
				}
				f.Path = hub.MoveInto(f.Path, outputDir)
			}); err != nil {
				f.Err, f.Warning = err.Error(), ""
			}
			js.Quiet(func() { s.call("menuClose", nil) })
			saved = append(saved, f)
		}
	})
	return saved
}

// downloadAudio makes sure that the audio is complete. AI Studio can return a part of it
// although Run has finished, both from the player and from the download button. A file is
// accepted when it is as long as the player says. Without that length, both sources are
// tried in turn until the longest size was seen twice. A browser can block the second
// automatic download of a page, so the first one has to be right.
func (s *Studio) downloadAudio(t target, format string, progress mcp.Progress) (file, warning string) {
	type take struct {
		file string
		audio
		times int
	}
	least := float64(s.speechChars) / maxCharsPerSecond
	shown := js.V{}
	matches := func(a *take) bool { // the player rounds to whole seconds
		return !shown.IsNull() && a.timed && a.seconds >= shown.Num()-1
	}
	enough := func(a *take) bool {
		return !a.timed || (a.seconds >= least && (shown.IsNull() || matches(a)))
	}
	end := time.Now().Add(s.timing.AudioCheck)
	broken := map[bool]bool{}
	var best *take
	var lastErr error
	gap := s.timing.Media
	var tries []string
	for n := 0; ; n++ {
		viaButton := n%2 == 1
		if len(broken) > 0 {
			viaButton = broken[false]
		}
		source := "player"
		if viaButton {
			source = "button"
		}
		if v := s.call("read", nil).Get("audioSeconds"); !v.IsNull() {
			shown = v
		}
		if err := js.Try(func() {
			got := &take{times: 1}
			downloads.Run(func() { got.file = s.downloadOne(t, viaButton, format, progress) })
			var err error
			js.Await(func() { got.audio, err = audioInfo(got.file) })
			js.Must(err)
			tries = append(tries, fmt.Sprintf("%s %d bytes", source, got.size))
			switch {
			case best != nil && got.size <= best.size:
				if got.size == best.size {
					best.times++
				}
				if got.file != best.file {
					_ = os.Remove(got.file)
				}
			default:
				if best != nil && got.file != best.file {
					_ = os.Remove(best.file)
				}
				best = got
			}
		}); err != nil {
			lastErr = err
			tries = append(tries, source+" failed: "+err.Error())
			broken[viaButton] = true
		}
		js.Quiet(func() { s.call("menuClose", nil) })
		if best != nil && enough(best) && (best.times >= 2 || matches(best)) {
			return best.file, ""
		}
		if len(broken) == 2 || (best != nil && len(broken) > 0) || !time.Now().Add(gap).Before(end) {
			break
		}
		progress("Checking that the audio is complete")
		js.Sleep(gap)
		gap = min(gap*3/2, 4*s.timing.Media)
	}
	if best == nil {
		js.Must(lastErr)
	}
	length, verdict := "", "is too short for its text"
	if best.timed {
		length = fmt.Sprintf(" (%.1f seconds)", best.seconds)
	}
	if enough(best) {
		verdict = "could not be confirmed complete"
	}
	return best.file, fmt.Sprintf("audio%s %s [%s]", length, verdict, strings.Join(tries, "; "))
}

func (s *Studio) downloadOne(t target, viaButton bool, format string, progress mcp.Progress) string {
	since := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	params := js.P{"index": t.index, "format": js.Or(format)}
	if t.kind == "audio" {
		params["viaButton"] = viaButton
	}
	start := s.call("downloadStart", params)
	var options []string
	var found js.V
	switch start.S("action") {
	case "none":
		js.Fail("Download button for %s not found.", t.kind)
	case "url":
		found = s.call("downloadUrl", js.P{"url": start.S("url")})
	default:
		var problem string
		if err := js.Try(func() {
			found = js.Poll(s.timing.DownloadStart, s.tick, func() js.V {
				if f := s.call("downloadFind", js.P{"since": since}); f.Truthy() {
					return f
				}
				if o := s.call("downloadPick", js.P{"format": js.Or(format)}).Get("options").Strings(); len(o) > 0 {
					options = o
				}
				return js.V{}
			})
		}); err != nil {
			problem = err.Error()
		} else if !found.Truthy() {
			menu := ""
			if len(options) > 0 {
				menu = " Menu options: " + strings.Join(options, ", ") + "."
			}
			problem = "The " + t.kind + " download did not start." + menu + " Check whether Chrome is asking for permission to download multiple files."
		}
		if problem != "" {
			var seen []string
			js.Quiet(func() { seen = s.call("downloadSeen", js.P{"since": since}).Strings() })
			if len(seen) == 0 {
				seen = []string{"none"}
			}
			js.Fail("%s New downloads seen: %s.", problem, strings.Join(seen, ", "))
		}
	}

	return s.until("The "+t.kind+` download has not finished. Check chrome://downloads, including any "Save as" dialog.`, func() js.V {
		d := s.call("downloadState", js.P{"id": found.Get("id")})
		if d.S("state") == "interrupted" {
			js.Fail("The %s download failed: %s", t.kind, js.String(d.Get("error")))
		}
		if d.T("blocked") {
			js.Fail("Chrome blocked this file. Review it yourself in chrome://downloads.")
		}
		progress(t.kind + ": " + js.String(d.Get("received")) + " bytes")
		return when(d.S("state") == "complete", d)
	}, 5*time.Minute).S("filename")
}

type audio struct {
	size    int
	seconds float64
	timed   bool // seconds is known, because the file is a WAV
}

// audioInfo reads the size of a file, and its length when it is a WAV.
func audioInfo(file string) (audio, error) {
	b, err := os.ReadFile(file)
	a := audio{size: len(b)}
	if err != nil || len(b) < 12 || string(b[:4]) != "RIFF" || string(b[8:12]) != "WAVE" {
		return a, err
	}
	a.timed = true
	rate := 0
	for at := 12; at+8 <= len(b); {
		size := int(binary.LittleEndian.Uint32(b[at+4:]))
		switch id := string(b[at : at+4]); {
		case id == "fmt " && at+22 <= len(b):
			// The byte rate in AI Studio's header is twice too high, so it is derived from the sample rate.
			rate = int(binary.LittleEndian.Uint32(b[at+12:])) * int(binary.LittleEndian.Uint16(b[at+20:]))
		case id == "data":
			// The header of a stream can claim more bytes than there are.
			if rate > 0 {
				a.seconds = float64(min(size, len(b)-at-8)) / float64(rate)
			}
			return a, nil
		}
		at += 8 + size + size%2
	}
	return a, nil
}
