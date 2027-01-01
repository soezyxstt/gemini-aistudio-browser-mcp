package gemini

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

// formatOf returns the extensions that fit the start of a file. The first one is used when
// the file has another extension.
func formatOf(b []byte) []string {
	at := func(i int, text string) bool {
		return len(b) >= i+len(text) && bytes.Equal(b[i:i+len(text)], []byte(text))
	}
	switch {
	case at(0, "\x89PNG"):
		return []string{".png"}
	case at(0, "\xff\xd8\xff"):
		return []string{".jpg", ".jpeg"}
	case at(0, "GIF8"):
		return []string{".gif"}
	case at(0, "RIFF") && at(8, "WEBP"):
		return []string{".webp"}
	case at(0, "RIFF") && at(8, "WAVE"):
		return []string{".wav"}
	case at(4, "ftypavif"):
		return []string{".avif"}
	case at(4, "ftyphei"), at(4, "ftypmif1"):
		return []string{".heic"}
	case at(4, "ftypM4A"):
		return []string{".m4a"}
	case at(4, "ftypqt"):
		return []string{".mov"}
	case at(4, "ftyp"):
		return []string{".mp4", ".m4v", ".m4a"}
	case at(0, "\x1aE\xdf\xa3"):
		return []string{".webm", ".mkv"}
	case at(0, "OggS"):
		return []string{".ogg", ".opus"}
	case at(0, "fLaC"):
		return []string{".flac"}
	case at(0, "%PDF"):
		return []string{".pdf"}
	case at(0, "ID3"), len(b) > 1 && b[0] == 0xff && b[1]&0xe0 == 0xe0 && b[1]&0x06 != 0:
		return []string{".mp3"}
	}
	return nil
}

// realExt is the extension that fits the content, or the one of the download when the
// content is not recognised.
func realExt(file string) string {
	given := filepath.Ext(file)
	in, err := os.Open(file)
	js.Must(err)
	defer in.Close()
	b := make([]byte, 16)
	n, _ := io.ReadFull(in, b)
	known := formatOf(b[:n])
	if known == nil || slices.Contains(known, strings.ToLower(given)) {
		return given
	}
	return known[0]
}

var (
	knownExt  = regexp.MustCompile(`(?i)\.(png|jpe?g|webp|gif|svg|bmp|tiff?|avif|heic|mp4|webm|mov|m4v|mp3|wav|m4a|ogg|flac|aac|md|html?|pdf|docx?|txt|csv|json|py|[jt]sx?|css|java|c|cpp|cs|go|rs|sh|sql|xlsx?|pptx?)$`)
	invisible = regexp.MustCompile(`[\x{200b}-\x{200f}\x{202a}-\x{202e}\x{2066}-\x{2069}\x{feff}]`)
	forbidden = regexp.MustCompile(`[\\/:*?"<>|\x00-\x1f\x7f]`)
)

// clearName builds a name like reply-2_pos-3_diagram.jpg. Without a caption it is
// reply-2_pos-3.jpg.
func clearName(reply, position int, caption, ext string) string {
	clean := knownExt.ReplaceAllString(caption, "")
	clean = squeeze(forbidden.ReplaceAllString(invisible.ReplaceAllString(clean, ""), "_"))
	name := strings.Trim(first(clean, 80), ". ")
	if name != "" {
		name = "_" + name
	}
	place := "latest"
	if reply > 0 {
		place = fmt.Sprintf("reply-%d", reply)
	}
	return fmt.Sprintf("%s_pos-%d%s%s", place, position, name, ext)
}

func first(s string, n int) string {
	r := []rune(s)
	return string(r[:min(n, len(r))])
}

func hashOf(file string) (string, error) {
	in, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer in.Close()
	h := sha256.New()
	_, err = io.Copy(h, in)
	return hex.EncodeToString(h.Sum(nil)), err
}

// replaceFile replaces the content in one step, so that nobody reads half a file.
func replaceFile(file, text string) error {
	temp := fmt.Sprintf("%s.%d.tmp", file, os.Getpid())
	if err := os.WriteFile(temp, []byte(text), 0o666); err != nil {
		return err
	}
	for n := 0; ; n++ {
		err := os.Rename(temp, file)
		if err == nil {
			return nil
		}
		// On Windows a virus scanner or another reader can hold the file for a moment.
		if n >= 10 {
			_ = os.Remove(temp)
			return err
		}
		time.Sleep(50 * time.Millisecond)
	}
}

var mappings js.Queue

// addToMapping records a file in mapping.json and keeps what is already there. It returns
// the path of the file that it wrote.
func addToMapping(dir, file string, i *item) (path string, err error) {
	mappings.Run(func() {
		js.Await(func() {
			var sum string
			if sum, err = hashOf(file); err != nil {
				return
			}
			entry := js.NewObj("file", filepath.Base(file), "reply", nil, "position", i.position, "kind", i.kind, "caption", js.Or(i.caption), "sha256", sum)
			if i.reply > 0 {
				entry.Set("reply", i.reply)
			}
			path, err = merge(dir, entry)
		})
	})
	return path, err
}

func merge(dir string, entry *js.Obj) (string, error) {
	unlock, err := lock(filepath.Join(dir, "mapping.json.lock"))
	if err != nil {
		return "", err
	}
	defer unlock()
	for n := 0; ; n++ {
		name := "mapping.json"
		if n > 0 {
			name = fmt.Sprintf("mapping (%d).json", n)
		}
		file := filepath.Join(dir, name)
		old, err := os.ReadFile(file)
		if errors.Is(err, fs.ErrNotExist) {
			old = []byte("[]")
		} else if err != nil {
			return "", err
		}
		v, err := js.Parse(bytes.TrimPrefix(old, []byte("\xef\xbb\xbf")))
		list, ok := v.X.([]any)
		if err != nil || !ok {
			continue // belongs to another program: leave it alone and use the next name
		}
		// Files are never overwritten, so the same name means that the old file is gone.
		list = slices.DeleteFunc(list, func(x any) bool { return js.V{X: x}.S("file") == entry.Get("file").Str() })
		return file, replaceFile(file, js.Pretty(append(list, entry))+"\n")
	}
}

// lock keeps other processes out: several agents may save to the same folder.
func lock(file string) (unlock func(), err error) {
	end := time.Now().Add(10 * time.Second)
	for {
		f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
		if err == nil {
			_ = f.Close()
			return func() { _ = os.Remove(file) }, nil
		}
		if !errors.Is(err, fs.ErrExist) && !errors.Is(err, fs.ErrPermission) {
			return nil, err
		}
		if info, err := os.Stat(file); err == nil && time.Since(info.ModTime()) > 30*time.Second {
			_ = os.Remove(file) // left by a process that died
		} else if !time.Now().Before(end) {
			return nil, fmt.Errorf("%s is in use", file)
		} else {
			time.Sleep(50 * time.Millisecond)
		}
	}
}
