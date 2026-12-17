package bridge

import (
	"context"
	"time"
)

// Only a paired worker advertising watch support can receive ticks. A tick
// carries no URL. The worker owns its schedules and selects one due entry.
func (h *Hub) watchClock(ctx context.Context, l *link) {
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-l.closed:
			return
		case <-ticker.C:
		}
		run, cancel := context.WithTimeout(ctx, 50*time.Second)
		_, err := h.CallBrowser(run, l.browser, Command{Session: "watch-clock", Action: "watch", stage: "tick", target: l, TimeoutMS: 50000})
		cancel()
		if err != nil && fault(err).Code == "browser_offline" {
			return
		}
	}
}
