package js

import (
	"fmt"
	"runtime/debug"
	"sync"
	"time"
)

// The Node server is single-threaded: state only changes at an await. Tool calls here
// hold this lock while they run and release it only while they wait, which gives the
// same guarantee without a lock around every field.
var loop turns

// turns is a lock that is handed over in the order it was asked for, like the event queue.
type turns struct {
	mu      sync.Mutex
	taken   bool
	waiting []chan struct{}
}

// ask takes a place in the line. The lock is held once the channel is closed.
func (t *turns) ask() <-chan struct{} {
	t.mu.Lock()
	defer t.mu.Unlock()
	turn := make(chan struct{})
	if t.taken {
		t.waiting = append(t.waiting, turn)
	} else {
		t.taken = true
		close(turn)
	}
	return turn
}

func (t *turns) Lock() { <-t.ask() }

func (t *turns) Unlock() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.waiting) == 0 {
		t.taken = false
		return
	}
	close(t.waiting[0])
	t.waiting = t.waiting[1:]
}

// Go runs fn on the loop in the background. Functions start in the order of the Go calls.
func Go(fn func()) {
	turn := loop.ask()
	go func() {
		<-turn
		defer loop.Unlock()
		fn()
	}()
}

// Enter runs fn on the loop.
func Enter(fn func()) {
	loop.Lock()
	defer loop.Unlock()
	fn()
}

// Await releases the loop while fn waits. The caller must be on the loop, fn must not
// touch shared state.
func Await(fn func()) {
	loop.Unlock()
	defer loop.Lock()
	fn()
}

func Sleep(d time.Duration) { Await(func() { time.Sleep(d) }) }

// Failure is an error meant for the user, thrown with Fail.
type Failure struct{ msg string }

func (f *Failure) Error() string { return f.msg }

// Fail stops the running tool call with a message. Try and the tool guard catch it; it
// never leaves a tool call.
func Fail(format string, args ...any) {
	if len(args) > 0 {
		format = fmt.Sprintf(format, args...)
	}
	panic(&Failure{format})
}

// Try runs fn and returns what it failed with.
func Try(fn func()) (err error) {
	done := false
	defer func() {
		if done {
			return
		}
		switch r := recover().(type) {
		case *Failure:
			err = r
		default:
			err = &Failure{fmt.Sprintf("Internal error: %v", r)}
			Log("%v\n%s", r, debug.Stack())
		}
	}()
	fn()
	done = true
	return nil
}

// Must fails with err when it is set.
func Must(err error) {
	if err != nil {
		Fail("%s", err.Error())
	}
}

// Quiet runs fn and ignores its failure.
func Quiet(fn func()) { _ = Try(fn) }

// Queue runs functions one after another, in the order they arrived. Use it on the loop.
type Queue struct{ tail chan struct{} }

func (q *Queue) Run(fn func()) {
	before, mine := q.tail, make(chan struct{})
	q.tail = mine
	defer close(mine)
	if before != nil {
		Await(func() { <-before })
	}
	fn()
}

// Poll repeats check until its result is truthy. It gives up after d and returns null.
func Poll(d, step time.Duration, check func() V) V {
	end := time.Now().Add(d)
	for {
		if v := check(); v.Truthy() {
			return v
		}
		if !time.Now().Before(end) {
			return V{}
		}
		Sleep(step)
	}
}
