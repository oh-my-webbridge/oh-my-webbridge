package bridge

import (
	"bytes"
	"context"
	"encoding/json"
	"runtime"
	"sync"
	"time"
)

type inspectionCache struct {
	mu      sync.Mutex
	reports map[string]*fileScan
}

type localRequest struct {
	Cmd       string `json:"cmd"`
	Folder    string `json:"folderId,omitempty"`
	ID        string `json:"inspectionId,omitempty"`
	Bookmark  string `json:"bookmarkId,omitempty"`
	Candidate string `json:"candidateId,omitempty"`
}

func (s *Server) localBookmarks(ctx context.Context, cmd Command) (json.RawMessage, error) {
	if !cmd.target.generations || runtime.GOOS == "windows" {
		return nil, &Fault{"unsupported", "select a paired profile on a Unix host"}
	}
	var req localRequest
	dec := json.NewDecoder(bytes.NewReader(cmd.Args))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil {
		return nil, &Fault{"invalid_args", "expected local bookmark options"}
	}
	release, err := s.bookmarks.reserve(cmd.target.id)
	if err != nil {
		return nil, err
	}
	defer release()
	send := func(stage string, data any) (json.RawMessage, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		part := cmd
		part.stage = stage
		args, err := json.Marshal(struct {
			localRequest
			Data any `json:"data,omitempty"`
		}{req, data})
		if err != nil || len(args) > 2<<20 {
			return nil, &Fault{"result_too_large", "choose a smaller bookmark folder"}
		}
		part.Args = args
		return s.Hub.CallResolved(ctx, part.target.browser, part)
	}
	if req.Cmd == "prepare" || req.Cmd == "selection" {
		return send("file_review", nil)
	}
	cache := &s.inspections
	forget := func() {
		cache.mu.Lock()
		defer cache.mu.Unlock()
		delete(cache.reports, req.ID)
	}
	if req.Cmd == "cancel" {
		reply, err := send("file_review", nil)
		if err == nil {
			forget()
		}
		return reply, err
	}
	if req.ID == "" || cmd.expected == "" || (req.Cmd != "inspect" && req.Cmd != "preview" && req.Cmd != "apply") {
		return nil, &Fault{"invalid_args", "prepare a local bookmark review first"}
	}
	raw, err := send("file_input", nil)
	if err != nil {
		return nil, err
	}
	var input fileInput
	if json.Unmarshal(raw, &input) != nil || len(input.Links) > 100 {
		return nil, &Fault{"invalid_reply", "invalid local bookmark list"}
	}
	cache.mu.Lock()
	scan := cache.reports[req.ID]
	cache.mu.Unlock()
	if req.Cmd == "inspect" {
		if scan != nil {
			return nil, &Fault{"stale_preview", "start another inspection"}
		}
		report, err := inspectFiles(ctx, input)
		if err != nil {
			return nil, err
		}
		cache.mu.Lock()
		if cache.reports == nil {
			cache.reports = map[string]*fileScan{}
		}
		if len(cache.reports) >= 16 {
			cache.mu.Unlock()
			return nil, &Fault{"busy", "too many active directory reviews"}
		}
		cache.reports[req.ID] = report
		cache.mu.Unlock()
		time.AfterFunc(10*time.Minute, forget)
		result, err := send("file_choices", report)
		if err != nil {
			forget()
		}
		return result, err
	}
	if scan == nil || !scan.valid(input, req.Bookmark, req.Candidate) {
		return nil, &Fault{"stale_preview", "check the original and replacement locations again"}
	}
	if req.Cmd == "apply" {
		defer forget()
	}
	return send("file_review", nil)
}
