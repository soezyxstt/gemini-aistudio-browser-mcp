package studio

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/soezyxstt/gemini-aistudio-browser-mcp/internal/js"
)

var safetyLevels = []string{"Off", "Block none", "Block few", "Block some", "Block most"}

// AI Studio keeps every system instruction in a list of the user. Only one entry with this
// title is used, so that the user's saved instructions are never overwritten.
const instructionTitle = "Agent MCP"

func names(items []js.V, key string) string {
	var out []string
	for _, i := range items {
		out = append(out, i.S(key))
	}
	return strings.Join(out, ", ")
}

func (s *Studio) readSettings() js.V {
	s.call("settingsExpand", nil)
	return s.call("settings", nil)
}

// setting reads one setting again, by its exact name.
func (s *Studio) setting(name string) js.V {
	for _, x := range s.call("settings", nil).List() {
		if x.S("name") == name {
			return x
		}
	}
	return js.V{}
}

func (s *Studio) findSetting(name string) js.V {
	key := settingKey(name)
	var all []js.V
	hit := js.Poll(1500*time.Millisecond, s.tick, func() js.V {
		all = s.readSettings().List()
		for _, x := range all {
			if settingKey(x.S("name")) == key {
				return x
			}
		}
		return js.V{}
	})
	if hit.IsNull() {
		js.Fail(`Setting "%s" does not exist for this model. Options: %s`, name, names(all, "name"))
	}
	return hit
}

func (s *Studio) openChoices(name string) []js.V {
	s.call("choiceOpen", js.P{"name": name})
	return s.list("choices", "The choices for "+name+" did not open.")
}

func (s *Studio) closeChoices(name string) {
	s.untilOK("The choices for "+name+" did not close.", func() bool {
		if len(s.call("choices", nil).List()) == 0 {
			return true
		}
		s.call("choiceClose", js.P{"name": js.Or(name)})
		return false
	})
}

func (s *Studio) settings(details bool) (result *js.Obj) {
	s.exclusive(func() {
		v := s.authorize()
		blockers(v)
		out := []any{}
		for _, x := range s.readSettings().List() {
			o := x.Obj().Copy()
			if !x.T("disabled") {
				o.Delete("disabled")
			}
			if details && !x.T("disabled") {
				if x.S("type") == "choice" && !x.T("choices") {
					labels := []string{}
					for _, c := range s.openChoices(x.S("name")) {
						label := c.S("label")
						if c.T("disabled") {
							label += " (unavailable)"
						}
						labels = append(labels, label)
					}
					o.Set("choices", labels)
					s.closeChoices(x.S("name"))
				}
				if x.S("type") == "safety" {
					s.withPanel(func() { s.call("safetyOpen", nil) }, func() { o.Set("value", s.readSafety()) })
					o.Set("choices", safetyLevels)
				}
			}
			out = append(out, o)
		}
		result = js.NewObj("page", v.Get("page"), "area", areaOf(v.S("model")), "model", v.Get("model"), "settings", out)
		if v.S("page") == "speech" && !v.T("dialog") {
			result.Set("speech", s.call("speechState", nil))
		}
	})
	return result
}

func (s *Studio) setSettings(values *js.Obj) (done *js.Obj) {
	s.exclusive(func() {
		blockers(s.authorize())
		done = s.apply(values)
	})
	return done
}

// apply sets the values one by one and reads each back. It fails on the first that does not stick.
func (s *Studio) apply(values *js.Obj) *js.Obj {
	done := js.NewObj()
	// Toggles are switched off first, because some of them block each other.
	order := slices.Clone(values.Keys())
	off := func(name string) int {
		if values.Get(name).X == false {
			return 0
		}
		return 1
	}
	slices.SortStableFunc(order, func(a, b string) int { return off(a) - off(b) })
	for _, name := range order {
		if err := js.Try(func() {
			x := s.findSetting(name)
			done.Set(x.S("name"), s.set(x, values.Get(name)))
		}); err != nil {
			if done.Len() > 0 {
				js.Fail("%s (Already applied: %s.)", err, strings.Join(done.Keys(), ", "))
			}
			js.Must(err)
		}
	}
	return done
}

func (s *Studio) set(x, value js.V) any {
	name, current := x.S("name"), x.Get("value")
	if x.T("disabled") {
		js.Fail("%s is not available for this model or combination of settings.", name)
	}
	confirm := func(ok func(now js.V) bool) any {
		var now js.V
		s.untilOK(name+" did not change after it was set.", func() bool {
			v := s.setting(name)
			now = v.Get("value")
			return !v.IsNull() && ok(now)
		})
		return now.X
	}

	switch x.S("type") {
	case "toggle":
		switch value.X.(type) {
		case *js.Obj, []any:
			if !x.T("accepts") {
				js.Fail("%s only accepts true or false.", name)
			}
			return s.setJSON(x, value)
		}
		on, ok := value.X.(bool)
		if !ok {
			or := ""
			if x.T("accepts") {
				or = ", or a JSON object"
			}
			js.Fail("%s must be true or false%s.", name, or)
		}
		if current.X == on {
			return on
		}
		s.call("toggle", js.P{"name": name})
		v := confirm(func(now js.V) bool { return now.X == on })
		if on && x.T("accepts") { // switching it on opens an editor; close it unchanged
			js.Sleep(2 * s.tick)
			s.closeDialog()
		}
		return v

	case "number":
		return s.setNumber(x, value, confirm)

	case "choice":
		wanted := js.Norm(value)
		if js.Norm(current) == wanted {
			return current.X
		}
		fixed := x.T("choices") // shown on the page, no menu to open
		type option struct {
			label    string
			disabled bool
		}
		var options []option
		var labels []string
		if fixed {
			labels = x.Get("choices").Strings()
			for _, l := range labels {
				options = append(options, option{label: l})
			}
		} else {
			for _, o := range s.openChoices(name) {
				options = append(options, option{o.S("label"), o.T("disabled")})
				labels = append(labels, o.S("label"))
			}
		}
		at := slices.IndexFunc(options, func(o option) bool { return js.Norm(o.label) == wanted })
		if at < 0 || options[at].disabled {
			if !fixed {
				s.closeChoices(name)
			}
			why := "not found"
			if at >= 0 {
				why = "is not available right now"
			}
			js.Fail(`%s "%s" %s. Options: %s`, name, js.String(value), why, strings.Join(labels, ", "))
		}
		pick := "choicePick"
		if fixed {
			pick = "radioPick"
		}
		s.call(pick, js.P{"name": name, "label": options[at].label})
		return confirm(func(now js.V) bool { return js.Norm(now) == wanted })

	case "list":
		items := value.Strings()
		if _, many := value.X.([]any); !many {
			items = []string{js.String(value)}
		}
		s.untilOK("The old stop sequences were not removed.", func() bool { return s.call("stopClear", nil).Num() == 0 })
		for i, item := range items {
			s.call("stopAdd", js.P{"value": item})
			s.untilOK(`Stop sequence "`+item+`" was not accepted.`, func() bool { return len(s.setting(name).L("value")) == i+1 })
		}
		return confirm(func(now js.V) bool { return len(now.List()) == len(items) })

	case "text":
		return s.setSystem(js.String(value))
	case "safety":
		return s.setSafety(value)
	}
	js.Fail("The setting type of %s is not supported yet.", name)
	return nil
}

func (s *Studio) setNumber(x, value js.V, confirm func(func(js.V) bool) any) any {
	name := x.S("name")
	n := value.Num()
	if text := js.Trim(value.Str()); text != "" {
		if parsed, err := strconv.ParseFloat(text, 64); err == nil {
			n = parsed
		}
	}
	if math.IsNaN(n) || math.IsInf(n, 0) {
		js.Fail("%s must be a number.", name)
	}
	// Missing limits read as NaN, which compares as false.
	low, high, step := x.N("min"), x.N("max"), x.N("step")
	if n < low || n > high {
		limit := "the model's limit"
		if !x.Get("max").IsNull() {
			limit = js.String(high)
		}
		js.Fail("%s must be between %s and %s.", name, js.String(low), limit)
	}
	if steps := (n - low) / step; math.Abs(steps-math.Round(steps)) > 1e-6 {
		js.Fail("%s must be a multiple of %s.", name, js.String(step))
	}
	if x.N("value") == n {
		return n
	}
	s.call("setNumber", js.P{"name": name, "value": n})
	return confirm(func(now js.V) bool { return math.Abs(now.Num()-n) < 1e-6 })
}

var (
	createNew = regexp.MustCompile(`(?i)create new`)
	untitled  = regexp.MustCompile(`(?i)^(untitled.*)?$`)
)

func (s *Studio) setSystem(value string) any {
	s.withPanel(func() { s.call("systemOpen", nil) }, func() {
		var now js.V
		s.untilOK("The System instructions panel did not open.", func() bool {
			now = s.call("systemRead", nil)
			return now.T("open")
		})
		text, title := now.S("text"), now.S("title")
		if text == value {
			return
		}
		if title != instructionTitle && (title != "" || text != "" || value != "") {
			s.openInstruction()
		}
		s.call("systemWrite", js.P{"value": value, "title": instructionTitle})
		s.untilOK("System instructions were not saved completely.", func() bool { return s.call("systemRead", nil).S("text") == value })
		js.Sleep(s.timing.Poll) // the page saves after a short delay
	})
	start := []rune(js.Norm(value))
	start = start[:min(len(start), 40)]
	s.untilOK("System instructions were not applied to the chat.", func() bool {
		for _, x := range s.call("settings", nil).List() {
			if x.S("type") == "text" {
				return value == "" || strings.HasPrefix(js.Norm(x.Get("value")), string(start))
			}
		}
		return value == ""
	})
	return value
}

// openInstruction switches the panel to our own entry, or to a new one.
func (s *Studio) openInstruction() {
	s.call("systemMenu", nil)
	options := s.list("choices", "The instruction list did not open.")
	at := slices.IndexFunc(options, func(o js.V) bool { return o.S("label") == instructionTitle })
	if at < 0 {
		at = slices.IndexFunc(options, func(o js.V) bool { return createNew.MatchString(o.S("label")) })
	}
	if at < 0 {
		js.Fail(`"Create new instruction" option not found.`)
	}
	if options[at].T("selected") {
		s.closeChoices("")
	} else {
		s.call("choicePick", js.P{"label": options[at].S("label")})
	}
	s.untilOK("The new instruction entry did not open.", func() bool {
		v := s.call("systemRead", nil)
		return len(s.call("choices", nil).List()) == 0 &&
			(v.S("title") == instructionTitle || (!v.T("text") && untitled.MatchString(v.S("title"))))
	})
}

func (s *Studio) readSafety() *js.Obj {
	out := js.NewObj()
	for _, r := range s.list("safetyRead", "The Safety settings dialog did not open.") {
		out.Set(r.S("name"), r.Get("value"))
	}
	return out
}

func (s *Studio) setSafety(value js.V) any {
	wanted := value.Obj()
	if wanted == nil {
		js.Fail(`Safety settings must be an object, for example {"Harassment":"Block some"}.`)
	}
	var result *js.Obj
	s.withPanel(func() { s.call("safetyOpen", nil) }, func() {
		known := s.readSafety().Keys()
		type change struct {
			name  string
			level int
		}
		var plan []change
		for _, k := range wanted.Keys() {
			v := wanted.Get(k)
			at := slices.IndexFunc(known, func(n string) bool { return js.Norm(n) == js.Norm(k) })
			level := slices.IndexFunc(safetyLevels, func(l string) bool { return js.Norm(l) == js.Norm(v) })
			if at < 0 {
				js.Fail(`Category "%s" not found. Options: %s`, k, strings.Join(known, ", "))
			}
			if level < 0 {
				js.Fail(`Level "%s" not found. Options: %s`, js.String(v), strings.Join(safetyLevels, ", "))
			}
			plan = append(plan, change{known[at], level})
		}
		for _, c := range plan {
			s.call("safetySet", js.P{"name": c.name, "step": c.level})
			s.untilOK(c.name+" did not change.", func() bool { return s.readSafety().Get(c.name).Str() == safetyLevels[c.level] })
		}
		result = s.readSafety()
	})
	return result
}

// setJSON fills in the code editor behind a toggle, such as Structured outputs.
func (s *Studio) setJSON(x, value js.V) any {
	name := x.S("name")
	isOn := func() bool { return s.setting(name).T("value") }
	isOpen := func() bool { return !s.call("jsonRead", nil).IsNull() }
	if !x.T("value") {
		s.call("toggle", js.P{"name": name})
		s.untilOK(name+" did not turn on.", isOn)
		js.Sleep(s.timing.Poll)
	}
	if !isOpen() {
		s.call("jsonOpen", js.P{"kind": x.Get("accepts")})
	}
	s.untilOK("The "+name+" editor did not open.", isOpen)
	if err := js.Try(func() {
		text := js.Pretty(value)
		s.until("The Code Editor tab did not open.", func() js.V { return s.call("jsonWrite", js.P{"value": text}) })
		if s.call("jsonRead", nil).Str() != text {
			js.Fail("The %s editor content does not match what was written.", name)
		}
		js.Sleep(s.tick)
		if bad := s.call("jsonError", nil); bad.Truthy() {
			js.Fail("AI Studio rejected the JSON for %s: %s", name, js.String(bad))
		}
		s.call("jsonSave", nil)
		problem := "the dialog did not close"
		saved := js.Poll(s.timing.Step, s.tick, func() js.V {
			if bad := s.call("jsonError", nil); !bad.IsNull() {
				problem = js.String(bad)
			} else {
				problem = "the dialog did not close"
			}
			return js.V{X: !isOpen()}
		})
		if !saved.Truthy() {
			js.Fail("AI Studio rejected the JSON for %s: %s", name, problem)
		}
	}); err != nil {
		js.Quiet(s.closeDialog)
		js.Must(err)
	}
	if !isOn() {
		js.Fail("%s turned off again after saving.", name)
	}
	return value.X
}
