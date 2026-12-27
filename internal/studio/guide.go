package studio

import "strings"

// guide returns the voice guide, or its introduction with one section.
func guide(doc, topic string) string {
	if topic == "" {
		return doc
	}
	parts := strings.Split("\n"+doc, "\n## ")
	for _, p := range parts[1:] {
		if title, _, _ := strings.Cut(p, "\n"); strings.TrimSpace(title) == topic {
			return strings.TrimSpace(parts[0]) + "\n\n## " + strings.TrimSpace(p)
		}
	}
	return doc
}
