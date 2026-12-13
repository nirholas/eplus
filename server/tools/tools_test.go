package tools

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/noonien/codoc"
)

// Echo repeats text n times.
// text: The text to repeat.
// n: How many times.
func Echo(text string, n int) string { return strings.Repeat(text, n) }

// Sum adds numbers.
// nums: Numbers to add.
func Sum(ctx context.Context, nums []float64) (float64, error) {
	if ctx == nil {
		return 0, errors.New("nil context")
	}
	var s float64
	for _, n := range nums {
		s += n
	}
	return s, nil
}

// Fail always fails.
func Fail() error { return errors.New("boom") }

type counter struct{ n int }

// Add increments the counter.
// by: Amount to add.
func (c *counter) Add(by int) int { c.n += by; return c.n }

func init() {
	codoc.Register(codoc.Package{
		ID:   "github.com/nirholas/server/tools",
		Name: "tools",
		Functions: map[string]codoc.Function{
			"Echo": {Name: "Echo", Doc: "Echo repeats text n times.\ntext: The text to repeat.\nn: How many times.", Args: []string{"text", "n"}},
			"Sum":  {Name: "Sum", Doc: "Sum adds numbers.\nnums: Numbers to add.", Args: []string{"ctx", "nums"}},
			"Fail": {Name: "Fail", Doc: "Fail always fails."},
		},
		Structs: map[string]codoc.Struct{
			"counter": {Name: "counter", Methods: map[string]codoc.Function{
				"Add": {Name: "Add", Doc: "Add increments the counter.\nby: Amount to add.", Args: []string{"by"}},
			}},
		},
	})
}

func newRepo(t *testing.T) (*Repo, *counter) {
	t.Helper()
	c := &counter{}
	r, err := New(Echo, Sum, Fail, c.Add)
	if err != nil {
		t.Fatal(err)
	}
	return r, c
}

func TestSchema(t *testing.T) {
	r, _ := newRepo(t)
	got, err := json.Marshal(r.Schema())
	if err != nil {
		t.Fatal(err)
	}
	want := `[` +
		`{"type":"function","function":{"name":"Echo","description":"Echo repeats text n times.\ntext: The text to repeat.\nn: How many times.","parameters":{"type":"object","properties":{"n":{"type":"integer","description":"How many times."},"text":{"type":"string","description":"The text to repeat."}},"required":["text","n"]}}},` +
		`{"type":"function","function":{"name":"Sum","description":"Sum adds numbers.\nnums: Numbers to add.","parameters":{"type":"object","properties":{"nums":{"type":"array","description":"Numbers to add.","items":{"type":"number"}}},"required":["nums"]}}},` +
		`{"type":"function","function":{"name":"Fail","description":"Fail always fails.","parameters":{"type":"object","properties":{},"required":[]}}},` +
		`{"type":"function","function":{"name":"Add","description":"Add increments the counter.\nby: Amount to add.","parameters":{"type":"object","properties":{"by":{"type":"integer","description":"Amount to add."}},"required":["by"]}}}` +
		`]`
	if string(got) != want {
		t.Errorf("schema mismatch\n got: %s\nwant: %s", got, want)
	}
}

func TestInvoke(t *testing.T) {
	r, c := newRepo(t)
	ctx := context.Background()

	// Arguments arrive JSON-decoded: numbers are float64.
	out, err := r.Invoke(ctx, "Echo", map[string]any{"text": "ab", "n": float64(3)})
	if err != nil || out != "ababab" {
		t.Errorf("Echo = %v, %v", out, err)
	}
	out, err = r.Invoke(nil, "Sum", map[string]any{"nums": []any{1.5, 2.5}})
	if err != nil || out != 4.0 {
		t.Errorf("Sum = %v, %v", out, err)
	}
	if _, err = r.Invoke(ctx, "Add", map[string]any{"by": float64(2)}); err != nil || c.n != 2 {
		t.Errorf("Add: n=%d err=%v", c.n, err)
	}
	if _, err = r.Invoke(ctx, "Fail", nil); err == nil || err.Error() != "boom" {
		t.Errorf("Fail err = %v", err)
	}
}

func TestInvokeErrors(t *testing.T) {
	r, _ := newRepo(t)
	ctx := context.Background()
	if _, err := r.Invoke(ctx, "Nope", nil); !errors.Is(err, ErrNotFound) || err.Error() != "tool not found: Nope" {
		t.Errorf("not found err = %v", err)
	}
	if _, err := r.Invoke(ctx, "Echo", map[string]any{"text": "x"}); err == nil || !strings.Contains(err.Error(), `missing argument "n"`) {
		t.Errorf("missing arg err = %v", err)
	}
	if _, err := r.Invoke(ctx, "Echo", map[string]any{"text": "x", "n": "three"}); err == nil || !strings.Contains(err.Error(), `argument "n"`) {
		t.Errorf("bad type err = %v", err)
	}
	if _, err := r.Invoke(ctx, "Echo", map[string]any{"text": "x", "n": 1.5}); err == nil {
		t.Error("non-integer for int argument should fail")
	}
}

func TestNewErrors(t *testing.T) {
	undocumented := func(string) string { return "" }
	if _, err := New(undocumented); err == nil || !strings.Contains(err.Error(), "no codoc documentation") {
		t.Errorf("undocumented err = %v", err)
	}
	if _, err := New(Echo, Echo); err == nil || !strings.Contains(err.Error(), "duplicate tool name") {
		t.Errorf("duplicate err = %v", err)
	}
	if _, err := New(42); err == nil {
		t.Error("non-function should fail")
	}
}
