package mcp

import (
	"fmt"
	"math"
	"regexp"
	"strings"
	"sync"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

var patterns sync.Map

func pattern(expr string) *regexp.Regexp {
	if re, ok := patterns.Load(expr); ok {
		return re.(*regexp.Regexp)
	}
	re := regexp.MustCompile(expr)
	patterns.Store(expr, re)
	return re
}

// check validates value against the subset of JSON Schema that the tools use, fills in
// defaults and trims strings that must not be empty. Problems are added to bad.
func check(schema js.V, value any, path string, bad *[]string) any {
	report := func(format string, args ...any) {
		at := ""
		if path != "" {
			at = " at " + path
		}
		*bad = append(*bad, fmt.Sprintf(format, args...)+at)
	}
	kind := schema.S("type")
	wrong := func() any {
		report("Invalid input: expected %s, received %s", kind, typeName(value))
		return value
	}
	child := func(key string) string {
		if path == "" {
			return key
		}
		return path + "." + key
	}
	switch kind {
	case "string":
		s, ok := value.(string)
		if !ok {
			return wrong()
		}
		if schema.Has("minLength") {
			s = js.Trim(s)
			if n := schema.N("minLength"); float64(js.Len(s)) < n {
				report("Too small: expected string to have >=%v characters", n)
			}
		}
		if n := schema.N("maxLength"); float64(js.Len(s)) > n {
			report("Too big: expected string to have <=%v characters", n)
		}
		if p := schema.S("pattern"); p != "" && !pattern(p).MatchString(s) {
			report("Invalid string: must match pattern /%s/", p)
		}
		if options := schema.Get("enum").Strings(); len(options) > 0 {
			for _, o := range options {
				if o == s {
					return s
				}
			}
			report(`Invalid option: expected one of "%s"`, strings.Join(options, `"|"`))
		}
		return s
	case "number", "integer":
		n, ok := value.(float64)
		if !ok {
			return wrong()
		}
		if kind == "integer" && n != math.Trunc(n) {
			report("Invalid input: expected int, received number")
		}
		if low := schema.N("minimum"); n < low {
			report("Too small: expected number to be >=%v", low)
		}
		if high := schema.N("maximum"); n > high {
			report("Too big: expected number to be <=%v", high)
		}
		return n
	case "boolean":
		if _, ok := value.(bool); !ok {
			return wrong()
		}
		return value
	case "array":
		list, ok := value.([]any)
		if !ok {
			return wrong()
		}
		if n := schema.N("minItems"); float64(len(list)) < n {
			report("Too small: expected array to have >=%v items", n)
		}
		if n := schema.N("maxItems"); float64(len(list)) > n {
			report("Too big: expected array to have <=%v items", n)
			return value
		}
		out := make([]any, len(list))
		for i, x := range list {
			out[i] = check(schema.Get("items"), x, fmt.Sprintf("%s[%d]", path, i), bad)
		}
		return out
	case "object":
		in, ok := value.(*js.Obj)
		if !ok {
			return wrong()
		}
		out := js.NewObj()
		props := schema.Get("properties")
		for _, key := range props.Obj().Keys() {
			switch prop := props.Get(key); {
			case in.Has(key):
				out.Set(key, check(prop, in.Get(key).X, child(key), bad))
			case prop.Has("default"):
				out.Set(key, prop.Get("default").X)
			}
		}
		for _, r := range schema.Get("required").Strings() {
			if !in.Has(r) {
				report("Invalid input: expected %s, received undefined at %s", props.Get(r).S("type"), child(r))
			}
		}
		// Unknown keys are dropped, except where the schema describes them.
		if extra := schema.Get("additionalProperties"); extra.Obj() != nil {
			for _, key := range in.Keys() {
				if !props.Has(key) {
					out.Set(key, check(extra, in.Get(key).X, child(key), bad))
				}
			}
		}
		return out
	}
	return value // no type: anything goes
}

func typeName(value any) string {
	switch value.(type) {
	case nil:
		return "null"
	case bool:
		return "boolean"
	case float64:
		return "number"
	case string:
		return "string"
	case []any:
		return "array"
	}
	return "object"
}
