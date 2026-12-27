// Package js holds the few JavaScript semantics this program relies on: dynamic
// values that keep their key order, truthiness, and a single-threaded event loop.
// The Node server in packages/ is the reference; these helpers keep the port close to it.
package js

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
)

// Obj is a JSON object that remembers the order of its keys.
type Obj struct {
	keys []string
	m    map[string]any
}

// NewObj builds an object from alternating keys and values.
func NewObj(kv ...any) *Obj {
	o := &Obj{m: map[string]any{}}
	for i := 0; i+1 < len(kv); i += 2 {
		o.Set(kv[i].(string), kv[i+1])
	}
	return o
}

func (o *Obj) Set(key string, value any) *Obj {
	if _, ok := o.m[key]; !ok {
		o.keys = append(o.keys, key)
	}
	if v, ok := value.(V); ok {
		value = v.X
	}
	o.m[key] = value
	return o
}

func (o *Obj) Delete(key string) {
	if _, ok := o.m[key]; !ok {
		return
	}
	delete(o.m, key)
	for i, k := range o.keys {
		if k == key {
			o.keys = append(o.keys[:i:i], o.keys[i+1:]...)
			return
		}
	}
}

func (o *Obj) Keys() []string {
	if o == nil {
		return nil
	}
	return o.keys
}

func (o *Obj) Len() int { return len(o.Keys()) }

func (o *Obj) Get(key string) V {
	if o == nil {
		return V{}
	}
	return V{o.m[key]}
}

func (o *Obj) Has(key string) bool {
	if o == nil {
		return false
	}
	_, ok := o.m[key]
	return ok
}

// Spread copies every entry of other into o, like {...o, ...other}.
func (o *Obj) Spread(other *Obj) *Obj {
	for _, k := range other.Keys() {
		o.Set(k, other.m[k])
	}
	return o
}

// Copy returns a shallow copy.
func (o *Obj) Copy() *Obj { return NewObj().Spread(o) }

// V wraps a decoded JSON value: nil, bool, float64, string, []any or *Obj.
// Missing keys and wrong types read as empty values instead of failing.
type V struct{ X any }

func (v V) IsNull() bool { return v.X == nil }

func (v V) Obj() *Obj {
	o, _ := v.X.(*Obj)
	return o
}

func (v V) Get(key string) V { return v.Obj().Get(key) }

func (v V) Has(key string) bool { return v.Obj().Has(key) }

// Str is the string, or "" for any other type.
func (v V) Str() string {
	s, _ := v.X.(string)
	return s
}

// Num is the number, or NaN for any other type.
func (v V) Num() float64 {
	if n, ok := v.X.(float64); ok {
		return n
	}
	return math.NaN()
}

func (v V) List() []V {
	a, _ := v.X.([]any)
	out := make([]V, len(a))
	for i, x := range a {
		out[i] = V{x}
	}
	return out
}

func (v V) Strings() []string {
	var out []string
	for _, x := range v.List() {
		out = append(out, String(x))
	}
	return out
}

// Truthy follows JavaScript: null, false, 0, NaN and "" are false.
func (v V) Truthy() bool {
	switch x := v.X.(type) {
	case nil:
		return false
	case bool:
		return x
	case float64:
		return x != 0 && !math.IsNaN(x)
	case string:
		return x != ""
	}
	return true
}

func (v V) T(key string) bool    { return v.Get(key).Truthy() }
func (v V) S(key string) string  { return v.Get(key).Str() }
func (v V) N(key string) float64 { return v.Get(key).Num() }
func (v V) L(key string) []V     { return v.Get(key).List() }

// P is a parameter object. Entries that are an untyped nil are left out, like undefined.
type P map[string]any

// String converts like JavaScript's String().
func String(value any) string {
	switch x := value.(type) {
	case V:
		return String(x.X)
	case nil:
		return "null"
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case float64:
		b, err := json.Marshal(x)
		if err != nil {
			return "NaN"
		}
		return string(b)
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			if e != nil {
				parts[i] = String(e)
			}
		}
		return strings.Join(parts, ",")
	}
	return "[object Object]"
}

// Parse decodes JSON and keeps the key order.
func Parse(data []byte) (V, error) {
	// Checked first because it also limits the nesting depth.
	if !json.Valid(data) {
		return V{}, errors.New("invalid JSON")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	x, err := parse(d)
	if err != nil && err != io.EOF {
		return V{}, err
	}
	return V{x}, nil
}

func parse(d *json.Decoder) (any, error) {
	t, err := d.Token()
	if err != nil {
		return nil, err
	}
	switch t {
	case json.Delim('{'):
		o := NewObj()
		for d.More() {
			k, err := d.Token()
			if err != nil {
				return nil, err
			}
			v, err := parse(d)
			if err != nil {
				return nil, err
			}
			o.Set(k.(string), v)
		}
		_, err = d.Token()
		return o, err
	case json.Delim('['):
		a := []any{}
		for d.More() {
			v, err := parse(d)
			if err != nil {
				return nil, err
			}
			a = append(a, v)
		}
		_, err = d.Token()
		return a, err
	}
	return t, nil
}

// JSON encodes like JSON.stringify(value).
func JSON(value any) string { return stringify(value, "") }

// Pretty encodes like JSON.stringify(value, null, 2).
func Pretty(value any) string { return stringify(value, "  ") }

func stringify(value any, indent string) string {
	var b strings.Builder
	write(&b, value, indent, "\n")
	return b.String()
}

func write(b *strings.Builder, value any, indent, newline string) {
	list := func(open, end byte, n int, item func(i int)) {
		b.WriteByte(open)
		for i := range n {
			if i > 0 {
				b.WriteByte(',')
			}
			if indent != "" {
				b.WriteString(newline + indent)
			}
			item(i)
		}
		if n > 0 && indent != "" {
			b.WriteString(newline)
		}
		b.WriteByte(end)
	}
	object := func(keys []string, get func(string) any) {
		list('{', '}', len(keys), func(i int) {
			quote(b, keys[i])
			b.WriteByte(':')
			if indent != "" {
				b.WriteByte(' ')
			}
			write(b, get(keys[i]), indent, newline+indent)
		})
	}
	switch x := value.(type) {
	case V:
		write(b, x.X, indent, newline)
	case nil:
		b.WriteString("null")
	case string:
		quote(b, x)
	case int:
		b.WriteString(strconv.Itoa(x))
	case bool:
		b.WriteString(strconv.FormatBool(x))
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			b.WriteString("null")
		} else {
			b.WriteString(String(x))
		}
	case []any:
		list('[', ']', len(x), func(i int) { write(b, x[i], indent, newline+indent) })
	case []V:
		list('[', ']', len(x), func(i int) { write(b, x[i], indent, newline+indent) })
	case []string:
		list('[', ']', len(x), func(i int) { quote(b, x[i]) })
	case *Obj:
		if x == nil {
			b.WriteString("null")
			return
		}
		object(x.keys, func(k string) any { return x.m[k] })
	case P:
		var keys []string
		for k, v := range x {
			if v != nil {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		object(keys, func(k string) any { return x[k] })
	default:
		panic("js: value cannot be encoded as JSON")
	}
}

func quote(b *strings.Builder, s string) {
	const hex = "0123456789abcdef"
	b.WriteByte('"')
	for _, r := range s {
		switch {
		case r == '"' || r == '\\':
			b.WriteByte('\\')
			b.WriteRune(r)
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\r':
			b.WriteString(`\r`)
		case r == '\t':
			b.WriteString(`\t`)
		case r == '\b':
			b.WriteString(`\b`)
		case r == '\f':
			b.WriteString(`\f`)
		case r < 0x20:
			b.WriteString(`\u00`)
			b.WriteByte(hex[r>>4])
			b.WriteByte(hex[r&15])
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
}

// Len is the string length in UTF-16 units, like JavaScript's length.
func Len(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// Trim removes the same white space as String.prototype.trim.
func Trim(s string) string {
	return strings.TrimFunc(s, func(r rune) bool { return r == 0xFEFF || (unicode.IsSpace(r) && r != 0x85) })
}

// Same compares two labels, ignoring case and outer white space.
func Same(a, b string) bool { return strings.ToLower(Trim(a)) == strings.ToLower(Trim(b)) }

var notWord = regexp.MustCompile(`[^\p{L}\p{N}]+`)

// Norm reduces a label to its lowercase letters and digits.
func Norm(value any) string { return notWord.ReplaceAllString(strings.ToLower(String(value)), "") }

// Or returns nil for an empty string, so that P leaves the entry out.
func Or(s string) any {
	if s == "" {
		return nil
	}
	return s
}
