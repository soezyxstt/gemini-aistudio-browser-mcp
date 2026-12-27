package js

import "testing"

func TestJSONMatchesJavaScript(t *testing.T) {
	v, err := Parse([]byte(`{"b":1.50,"a":[],"c":{},"d":[1,{"x":null}],"e":"<&>\u2028\u0001\n","f":1e21,"g":1e-7}`))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := JSON(v), "{\"b\":1.5,\"a\":[],\"c\":{},\"d\":[1,{\"x\":null}],\"e\":\"<&>\u2028\\u0001\\n\",\"f\":1e+21,\"g\":1e-7}"; got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	if got, want := Pretty(NewObj("a", []any{}, "b", []string{"x"}, "c", NewObj("d", true))), "{\n  \"a\": [],\n  \"b\": [\n    \"x\"\n  ],\n  \"c\": {\n    \"d\": true\n  }\n}"; got != want {
		t.Errorf("got %s", got)
	}
}

func TestTryInsidePanic(t *testing.T) {
	cleaned := false
	err := Try(func() {
		defer Quiet(func() { cleaned = true; Fail("ignored") })
		Fail("first")
	})
	if err == nil || err.Error() != "first" || !cleaned {
		t.Errorf("got %v, cleaned %v", err, cleaned)
	}
}

func TestQueueKeepsOrder(t *testing.T) {
	var q Queue
	var got []int
	done := make(chan struct{})
	Enter(func() {
		for i := range 5 {
			started := make(chan struct{})
			go Enter(func() {
				close(started)
				q.Run(func() { Sleep(1e6); got = append(got, i) })
				if i == 4 {
					close(done)
				}
			})
			Await(func() { <-started })
		}
	})
	<-done
	for i, x := range got {
		if i != x {
			t.Fatalf("got %v", got)
		}
	}
}
