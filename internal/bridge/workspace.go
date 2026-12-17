package bridge

import (
	"context"
	"encoding/json"
	"time"
)

// A restore runs one navigation per worker command. The extension holds
// the reviewed URLs and checks the session and ordinal before each open.
func (s *Server) workspaceCommand(ctx context.Context, cmd Command) (json.RawMessage, error) {
	var args struct {
		Cmd    string `json:"cmd"`
		PlanID string `json:"planId"`
	}
	if json.Unmarshal(cmd.Args, &args) != nil {
		return nil, &Fault{"invalid_args", "expected workspace arguments"}
	}
	if args.Cmd != "restore" {
		return s.Hub.CallResolved(ctx, cmd.target.browser, cmd)
	}
	if cmd.expected == "" || args.PlanID == "" {
		return nil, &Fault{"stale_preview", "review the workspace in this session"}
	}
	cmd.stage = "begin"
	raw, err := s.Hub.CallResolved(ctx, cmd.target.browser, cmd)
	if err != nil {
		return nil, err
	}
	var receipt struct {
		State    string
		Count    int
		Accepted bool
	}
	if json.Unmarshal(raw, &receipt) != nil || receipt.Count < 1 || receipt.Count > 32 {
		return nil, &Fault{"outcome_unknown", "inspect the workspace restore receipt"}
	}
	if receipt.Accepted && receipt.State == "opening" {
		go s.restoreWorkspace(cmd, args.PlanID, receipt.Count)
	}
	return raw, nil
}

func (s *Server) restoreWorkspace(cmd Command, id string, count int) {
	cmd.stage = "open"
	cmd.TimeoutMS = 30000
	for ordinal := range count {
		args, err := json.Marshal(map[string]any{"cmd": "restore", "planId": id, "offset": ordinal})
		if err != nil {
			return
		}
		cmd.Args = args
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		slots := s.ordinary[cmd.target.browser]
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			cancel()
			return
		}
		raw, err := s.Hub.CallResolved(ctx, cmd.target.browser, cmd)
		<-slots
		cancel()
		if err != nil {
			return
		}
		var receipt struct{ State string }
		if json.Unmarshal(raw, &receipt) != nil || receipt.State != "opening" {
			return
		}
	}
}
