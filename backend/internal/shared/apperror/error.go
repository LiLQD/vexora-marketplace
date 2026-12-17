package apperror

import "fmt"

// Error describes a safe public failure; Cause is reserved for contextual logs.
type Error struct {
	Kind    string
	Code    string
	Message string
	Fields  map[string]string
	Cause   error
}

func (e *Error) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("%s: %v", e.Message, e.Cause)
	}
	return e.Message
}
func (e *Error) Unwrap() error { return e.Cause }
