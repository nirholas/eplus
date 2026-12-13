// Package tools exposes plain Go functions as LLM tools. It builds each tool's
// JSON schema from the doc comments that codoc registers at init time (see the
// go:generate line in toolfns) and invokes the function with JSON arguments.
//
// Doc comment conventions:
//
//	// What the tool does (used as the tool description).
//	// argName: what this argument means (used as the parameter description).
//	func MyTool(argName string) string
//
// A leading context.Context parameter is filled in by Invoke and is not part
// of the schema. Supported results are (), (T), (error) and (T, error).
package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"runtime"
	"strings"

	"github.com/nirholas/server/schema"
	"github.com/noonien/codoc"
)

// ErrNotFound is returned by Invoke when the repo has no tool with that name.
var ErrNotFound = errors.New("tool not found")

var (
	ctxType   = reflect.TypeOf((*context.Context)(nil)).Elem()
	errorType = reflect.TypeOf((*error)(nil)).Elem()
	argLine   = regexp.MustCompile(`^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$`)
)

// Repo is a set of tools with unique names.
type Repo struct {
	tools  []*tool
	byName map[string]*tool
}

type tool struct {
	name    string
	fn      reflect.Value
	args    []string // names of the JSON arguments, in call order
	withCtx bool
	schema  schema.Function
}

// New builds a Repo from functions or method values. Every function must have
// codoc documentation registered, so that argument names are known.
func New(fns ...any) (*Repo, error) {
	r := &Repo{byName: map[string]*tool{}}
	for _, fn := range fns {
		t, err := newTool(fn)
		if err != nil {
			return nil, err
		}
		if _, dup := r.byName[t.name]; dup {
			return nil, fmt.Errorf("tools: duplicate tool name %q", t.name)
		}
		r.tools = append(r.tools, t)
		r.byName[t.name] = t
	}
	return r, nil
}

// Schema returns the tool definitions in registration order.
func (r *Repo) Schema() []schema.Function {
	out := make([]schema.Function, len(r.tools))
	for i, t := range r.tools {
		out[i] = t.schema
	}
	return out
}

// Invoke calls the named tool with JSON-decoded arguments. It returns an error
// wrapping ErrNotFound when the tool does not exist, an argument error when
// arguments are missing or have the wrong type, and the tool's own error when
// it returns one.
func (r *Repo) Invoke(ctx context.Context, name string, args map[string]any) (any, error) {
	t, ok := r.byName[name]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, name)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	ft := t.fn.Type()
	in := make([]reflect.Value, 0, ft.NumIn())
	if t.withCtx {
		in = append(in, reflect.ValueOf(ctx))
	}
	for i, argName := range t.args {
		pt := ft.In(len(in))
		raw, present := args[argName]
		if !present {
			return nil, fmt.Errorf("tool %s: missing argument %q", name, argName)
		}
		v := reflect.New(pt)
		b, err := json.Marshal(raw)
		if err == nil {
			err = json.Unmarshal(b, v.Interface())
		}
		if err != nil {
			return nil, fmt.Errorf("tool %s: argument %q (#%d): %v", name, argName, i+1, err)
		}
		in = append(in, v.Elem())
	}
	return results(t.fn.Call(in))
}

func results(out []reflect.Value) (any, error) {
	switch len(out) {
	case 0:
		return nil, nil
	case 1:
		if out[0].Type() == errorType {
			if err, _ := out[0].Interface().(error); err != nil {
				return nil, err
			}
			return nil, nil
		}
		return out[0].Interface(), nil
	default:
		if err, _ := out[1].Interface().(error); err != nil {
			return nil, err
		}
		return out[0].Interface(), nil
	}
}

func newTool(fn any) (*tool, error) {
	v := reflect.ValueOf(fn)
	if v.Kind() != reflect.Func || v.IsNil() {
		return nil, fmt.Errorf("tools: %T is not a function", fn)
	}
	id, name := funcID(v)
	if err := checkResults(v.Type()); err != nil {
		return nil, fmt.Errorf("tools: %s: %w", id, err)
	}
	doc := codoc.GetFunction(id)
	if doc == nil {
		return nil, fmt.Errorf("tools: no codoc documentation registered for %s (run go generate)", id)
	}

	ft := v.Type()
	withCtx := ft.NumIn() > 0 && ft.In(0) == ctxType
	params := ft.NumIn()
	if withCtx {
		params--
	}
	args := doc.Args
	if withCtx && len(args) == ft.NumIn() {
		args = args[1:]
	}
	if len(args) != params {
		return nil, fmt.Errorf("tools: %s: codoc lists %d arguments, function takes %d (regenerate docs)", id, len(args), params)
	}
	if ft.IsVariadic() {
		return nil, fmt.Errorf("tools: %s: variadic functions are not supported", id)
	}

	argDocs := map[string]string{}
	for _, line := range strings.Split(doc.Doc, "\n") {
		if m := argLine.FindStringSubmatch(line); m != nil {
			argDocs[m[1]] = strings.TrimSpace(m[2])
		}
	}
	p := schema.Parameters{Type: "object", Properties: map[string]schema.Property{}, Required: []string{}}
	for i, a := range args {
		pt := ft.In(i)
		if withCtx {
			pt = ft.In(i + 1)
		}
		prop := property(pt)
		prop.Description = argDocs[a]
		p.Properties[a] = prop
		p.Required = append(p.Required, a)
	}
	return &tool{
		name:    name,
		fn:      v,
		args:    args,
		withCtx: withCtx,
		schema: schema.Function{
			Type: "function",
			Function: schema.Definition{
				Name:        name,
				Description: strings.TrimSpace(doc.Doc),
				Parameters:  p,
			},
		},
	}, nil
}

// funcID maps a function value to its codoc ID and tool name:
// "pkg/path.Func" -> ("pkg/path.Func", "Func") and the method value
// "pkg/path.(*Type).Method-fm" -> ("pkg/path.Type.Method", "Method").
func funcID(v reflect.Value) (id, name string) {
	full := runtime.FuncForPC(v.Pointer()).Name()
	full = strings.TrimSuffix(full, "-fm")
	slash := strings.LastIndex(full, "/")
	pkgEnd := slash + strings.Index(full[slash+1:], ".") + 1
	pkg, rest := full[:pkgEnd], full[pkgEnd+1:]
	rest = strings.NewReplacer("(*", "", ")", "").Replace(rest)
	name = rest[strings.LastIndex(rest, ".")+1:]
	return pkg + "." + rest, name
}

func checkResults(ft reflect.Type) error {
	switch ft.NumOut() {
	case 0, 1:
		return nil
	case 2:
		if ft.Out(1) != errorType {
			return errors.New("second result must be error")
		}
		return nil
	default:
		return errors.New("at most two results are supported")
	}
}

func property(t reflect.Type) schema.Property {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch t.Kind() {
	case reflect.String:
		return schema.Property{Type: "string"}
	case reflect.Bool:
		return schema.Property{Type: "boolean"}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return schema.Property{Type: "integer"}
	case reflect.Float32, reflect.Float64:
		return schema.Property{Type: "number"}
	case reflect.Slice, reflect.Array:
		items := property(t.Elem())
		return schema.Property{Type: "array", Items: &items}
	case reflect.Map, reflect.Struct:
		return schema.Property{Type: "object"}
	default: // interfaces: any JSON value
		return schema.Property{}
	}
}
