package hub

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

const (
	maxFiles = 10
	maxBytes = 100 << 20
	chunk    = 3 << 20 // a multiple of 3, so that the base64 of each part stands on its own
)

// Guards against a mistaken or prompt-injected agent.
var (
	sensitive = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(^|[\\/])\.(ssh|aws|gnupg|azure|kube|docker)([\\/]|$)`),
		regexp.MustCompile(`(?i)(^|[\\/])(\.netrc|\.npmrc|\.pypirc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|\.credentials\.json)$`),
		regexp.MustCompile(`(?i)\.(pem|key|pfx|p12|kdbx|keystore|jks)$`),
	}
	dotEnv    = regexp.MustCompile(`(?i)(^|[\\/])\.env(\.[^\\/]*)?$`)
	dotEnvDoc = regexp.MustCompile(`(?i)\.env\.(example|sample|template)$`)
)

func isSensitive(path string) bool {
	if dotEnv.MatchString(path) && !dotEnvDoc.MatchString(path) {
		return true
	}
	for _, re := range sensitive {
		if re.MatchString(path) {
			return true
		}
	}
	return false
}

var mimes = map[string]string{
	"txt": "text/plain", "md": "text/markdown", "csv": "text/csv", "html": "text/html", "json": "application/json",
	"pdf": "application/pdf", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp",
	"gif": "image/gif", "heic": "image/heic", "mp3": "audio/mpeg", "wav": "audio/wav", "m4a": "audio/mp4",
	"mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm", "zip": "application/zip",
	"docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	"xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	"pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}

func init() {
	for _, ext := range strings.Fields("js mjs cjs ts tsx jsx py java c h cpp cs go rs rb php sh ps1 sql yaml yml toml xml css log ini tex") {
		mimes[ext] = "text/plain"
	}
}

func mimeOf(path string) string {
	_, ext := splitName(path)
	if m := mimes[strings.ToLower(strings.TrimPrefix(ext, "."))]; m != "" {
		return m
	}
	return "application/octet-stream"
}

// splitName splits the last path element. A leading dot does not start an extension.
func splitName(path string) (name, ext string) {
	base := filepath.Base(path)
	ext = filepath.Ext(base)
	if ext == base {
		ext = ""
	}
	return strings.TrimSuffix(base, ext), ext
}

// File is a local file that passed CheckFiles.
type File struct {
	Path string
	Size int64
}

func (f File) Name() string { return filepath.Base(f.Path) }

// CheckFiles validates every file before any is uploaded. rootsVar names the environment
// variable that can limit uploads to certain folders.
func CheckFiles(files []string, rootsVar string) []File {
	if len(files) > maxFiles {
		js.Fail("At most %d files per prompt.", maxFiles)
	}
	var roots []string
	for _, r := range filepath.SplitList(os.Getenv(rootsVar)) {
		if r == "" {
			continue
		}
		real, err := filepath.EvalSymlinks(r)
		js.Must(err)
		roots = append(roots, real)
	}
	var out []File
	for _, given := range files {
		if !filepath.IsAbs(given) {
			js.Fail("File path must be absolute: %s", given)
		}
		// Links are resolved first, so that they cannot slip past the checks.
		real, err := filepath.EvalSymlinks(given)
		if err != nil {
			js.Fail("File not found: %s", given)
		}
		info, err := os.Stat(real)
		js.Must(err)
		switch {
		case !info.Mode().IsRegular():
			js.Fail("Not a file: %s", given)
		case info.Size() == 0:
			js.Fail("File is empty: %s", given)
		case info.Size() > maxBytes:
			js.Fail("File is larger than 100 MB: %s", given)
		case isSensitive(given) || isSensitive(real):
			js.Fail("Rejected because it looks like it contains credentials: %s", given)
		}
		allowed := len(roots) == 0
		for _, r := range roots {
			allowed = allowed || inside(r, real)
		}
		if !allowed {
			js.Fail("Outside %s: %s", rootsVar, given)
		}
		out = append(out, File{real, info.Size()})
	}
	return out
}

func inside(root, file string) bool {
	rel, err := filepath.Rel(root, file)
	return err == nil && rel != "." && !strings.HasPrefix(rel, "..")
}

// SendFile passes a file to the page in parts.
func SendFile(f File, call func(method string, params js.P, timeout ...time.Duration) js.V) {
	in, err := os.Open(f.Path)
	js.Must(err)
	defer in.Close()
	id := uuid()
	buf := make([]byte, chunk)
	for sent := int64(0); ; {
		n, err := io.ReadFull(in, buf)
		if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
			js.Must(err)
		}
		sent += int64(n)
		if n == 0 && sent < f.Size {
			js.Fail("File changed while being read: %s", f.Path)
		}
		last := sent >= f.Size
		call("attachChunk", js.P{
			"id": id, "name": f.Name(), "type": mimeOf(f.Path), "last": last,
			"data": base64.StdEncoding.EncodeToString(buf[:n]),
		}, time.Minute)
		if last {
			return
		}
	}
}

func uuid() string {
	var b [16]byte
	_, _ = rand.Read(b[:]) // never fails
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// OutputDir checks and creates the folder for downloads. Empty means the browser's own folder.
func OutputDir(dir string) {
	if dir != "" {
		js.Must(os.MkdirAll(dir, 0o777))
	}
}

// Since is the time from which a new download counts as ours. The browser stamps downloads
// with its own clock, which can run some milliseconds behind.
func Since() string {
	return time.Now().Add(-250 * time.Millisecond).UTC().Format("2006-01-02T15:04:05.000Z")
}

func RequireAbsolute(dir string) {
	if dir != "" && !filepath.IsAbs(dir) {
		js.Fail("output_dir must be an absolute path.")
	}
}

// MoveInto moves a file and never overwrites an existing one. An empty dir leaves it in place.
func MoveInto(file, dir string) string {
	if dir == "" || filepath.Clean(filepath.Dir(file)) == filepath.Clean(dir) {
		return file
	}
	return MoveAs(file, dir, filepath.Base(file))
}

// MoveAs moves a file under a new name and never overwrites an existing one.
func MoveAs(file, dir, as string) string {
	if filepath.Clean(file) == filepath.Join(dir, as) {
		return file
	}
	name, ext := splitName(as)
	for n := 0; ; n++ {
		suffix := ""
		if n > 0 {
			suffix = fmt.Sprintf(" (%d)", n)
		}
		target := filepath.Join(dir, name+suffix+ext)
		out, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		js.Must(err)
		js.Await(func() { err = copyTo(out, file) })
		if err != nil {
			_ = os.Remove(target) // ours: created above with O_EXCL
			js.Must(err)
		}
		js.Must(os.Remove(file))
		return target
	}
}

func copyTo(out *os.File, file string) error {
	in, err := os.Open(file)
	if err != nil {
		_ = out.Close()
		return err
	}
	defer in.Close()
	_, err = io.Copy(out, in)
	return errors.Join(err, out.Close())
}
