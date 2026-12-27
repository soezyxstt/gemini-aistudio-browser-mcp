package js

import (
	"fmt"
	"os"
)

// Log writes to stderr. stdout belongs to the MCP protocol.
func Log(format string, args ...any) { fmt.Fprintf(os.Stderr, format+"\n", args...) }
