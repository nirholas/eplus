// Package schema defines the OpenAI-style function-calling schema that the
// tool server returns from /tool_schema. The web client forwards it to OpenAI
// compatible providers as-is and converts it for Anthropic (see src/convo.js).
package schema

// Function is one tool definition: {"type": "function", "function": {...}}.
type Function struct {
	Type     string     `json:"type"`
	Function Definition `json:"function"`
}

// Definition names and describes a tool and its parameters.
type Definition struct {
	Name        string     `json:"name"`
	Description string     `json:"description,omitempty"`
	Parameters  Parameters `json:"parameters"`
}

// Parameters is the JSON Schema object describing a tool's arguments.
type Parameters struct {
	Type       string              `json:"type"`
	Properties map[string]Property `json:"properties"`
	Required   []string            `json:"required"`
}

// Property is the JSON Schema for a single argument.
type Property struct {
	Type        string    `json:"type,omitempty"`
	Description string    `json:"description,omitempty"`
	Items       *Property `json:"items,omitempty"`
}
