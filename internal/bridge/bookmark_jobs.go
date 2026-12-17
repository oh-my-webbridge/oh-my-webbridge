package bridge

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"strings"
	"sync"
	"time"
)

type bookmarkJobs struct {
	mu      sync.Mutex
	pairs   pairStore
	held    map[string]bool
	active  map[string]*bookmarkJob
	pending map[string]*bookmarkJob
}
type bookmarkJob struct {
	mu      sync.Mutex
	pair    folderPair
	aliases [2]string
	sides   [2]Command
	expires time.Time
	summary syncSummary
	done    <-chan struct{}
	stop    context.CancelFunc
}
type syncSummary struct {
	ID        string      `json:"previewId"`
	Pair      string      `json:"pairId"`
	State     string      `json:"state"`
	Total     [2]int      `json:"total"`
	Confirmed [2][]string `json:"confirmed"`
	Uncertain *[2]int     `json:"uncertain,omitempty"`
	Failure   string      `json:"failure,omitempty"`
}
type syncRequest struct {
	Cmd        string            `json:"cmd"`
	Folder     string            `json:"parentId"`
	Peer       string            `json:"peerProfile"`
	PeerFolder string            `json:"peerFolderId"`
	Pair       string            `json:"pairId"`
	Preview    string            `json:"previewId"`
	Decisions  map[string]string `json:"decisions"`
}

func (b *bookmarkJobs) reserve(ids ...string) (func(), error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.held == nil {
		b.held = map[string]bool{}
	}
	for _, id := range ids {
		if b.held[id] {
			return nil, &Fault{"busy", "a bookmark operation is in progress"}
		}
	}
	for _, id := range ids {
		b.held[id] = true
	}
	return func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		for _, id := range ids {
			delete(b.held, id)
		}
	}, nil
}

func (s *Server) bookmarkCommand(ctx context.Context, cmd Command) (json.RawMessage, error) {
	var req syncRequest
	if json.Unmarshal(cmd.Args, &req) != nil {
		return nil, &Fault{"invalid_args", "expected a bookmark command"}
	}
	if !strings.HasPrefix(req.Cmd, "sync_") {
		if req.Cmd == "preview" || req.Cmd == "apply" || req.Cmd == "cancel" {
			release, err := s.bookmarks.reserve(cmd.target.id)
			if err != nil {
				return nil, err
			}
			defer release()
		}
		return s.Hub.CallResolved(ctx, cmd.target.browser, cmd)
	}
	dec := json.NewDecoder(bytes.NewReader(cmd.Args))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil {
		return nil, &Fault{"invalid_args", "unexpected sync arguments"}
	}
	if !cmd.target.generations {
		return nil, &Fault{"unsupported", "sync requires two paired profiles"}
	}
	switch req.Cmd {
	case "sync_preview":
		return s.previewFolders(ctx, cmd, req)
	case "sync_forget":
		release, err := s.bookmarks.reserve(cmd.target.id)
		if err != nil {
			return nil, err
		}
		defer release()
		s.bookmarks.mu.Lock()
		pending := s.bookmarks.pending[req.Pair]
		s.bookmarks.mu.Unlock()
		if pending != nil {
			return nil, &Fault{"busy", "cancel the current sync preview first"}
		}
		err = s.bookmarks.pairs.change(s.Config.Dir, func(pairs map[string]folderPair) (bool, error) {
			pair, ok := pairs[req.Pair]
			if !ok || pair.Profiles[0] != cmd.target.id {
				return false, &Fault{"stale_ref", "select a saved folder pair"}
			}
			delete(pairs, req.Pair)
			return true, nil
		})
		return json.RawMessage(`{"state":"forgotten"}`), err
	case "sync_apply", "sync_cancel", "sync_status":
		s.bookmarks.mu.Lock()
		j := s.bookmarks.active[req.Preview]
		s.bookmarks.mu.Unlock()
		if j == nil || j.sides[0].Session != cmd.Session || j.sides[0].expected != cmd.expected || j.pair.Profiles[0] != cmd.target.id {
			return nil, &Fault{"stale_preview", "select a current sync preview in its original session"}
		}
		if !j.mu.TryLock() {
			return nil, &Fault{"busy", "bookmark sync is running"}
		}
		defer j.mu.Unlock()
		if req.Cmd == "sync_status" || j.summary.State != "pending" {
			return json.Marshal(j.summary)
		}
		release, err := s.bookmarks.reserve(j.pair.Profiles[:]...)
		if err != nil {
			return nil, err
		}
		defer release()
		if req.Cmd == "sync_cancel" {
			j.summary.State = "cancelled"
		} else {
			if time.Now().After(j.expires) {
				return nil, &Fault{"stale_preview", "request new previews"}
			}
			if err = j.check(ctx, s); err != nil {
				if fault(err).Code == "approval_required" {
					return nil, err
				}
				j.summary.State = "cancelled"
				j.finish(s)
				return nil, err
			}
			if err = j.execute(ctx, s); err != nil {
				j.summary.State = "stopped"
				j.summary.Failure = fault(err).Code
			} else {
				j.summary.State = "complete"
			}
		}
		j.finish(s)
		return json.Marshal(j.summary)
	default:
		return nil, &Fault{"invalid_args", "unknown sync command"}
	}
}

func (h *Hub) bookmarkAliases(ids [2]string) [2]string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return [2]string{h.profiles[ids[0]].Alias, h.profiles[ids[1]].Alias}
}

func (s *Server) previewFolders(ctx context.Context, cmd Command, req syncRequest) (json.RawMessage, error) {
	pair := folderPair{ID: rand.Text(), Folders: [2]string{req.Folder, req.PeerFolder}}
	if req.Pair != "" {
		if req.Folder != "" || req.Peer != "" || req.PeerFolder != "" {
			return nil, &Fault{"invalid_args", "choose a saved pair or two folders"}
		}
		err := s.bookmarks.pairs.change(s.Config.Dir, func(pairs map[string]folderPair) (bool, error) {
			record, ok := pairs[req.Pair]
			if !ok || record.Profiles[0] != cmd.target.id {
				return false, &Fault{"stale_ref", "choose a pair in the first profile"}
			}
			pair = record
			return false, nil
		})
		if err != nil {
			return nil, err
		}
		req.Peer = pair.Profiles[1]
	}
	if req.Peer == "" || pair.Folders[0] == "" || pair.Folders[1] == "" {
		return nil, &Fault{"invalid_args", "select both folders and the other profile"}
	}
	other := Command{Profile: req.Peer, Session: "sync-" + rand.Text(), Action: "bookmarks", TimeoutMS: cmd.TimeoutMS}
	if _, err := s.Hub.pin(&other); err != nil {
		return nil, err
	}
	if !other.target.generations || other.target.id == cmd.target.id {
		return nil, &Fault{"invalid_args", "choose a different paired profile"}
	}
	pair.Profiles = [2]string{cmd.target.id, other.target.id}
	aliases := s.Hub.bookmarkAliases(pair.Profiles)
	if aliases[0] == "" || aliases[1] == "" {
		return nil, &Fault{"unsupported", "sync requires two paired profiles"}
	}
	release, err := s.bookmarks.reserve(pair.Profiles[:]...)
	if err != nil {
		return nil, err
	}
	defer release()
	if err = s.bookmarks.pairs.change(s.Config.Dir, func(pairs map[string]folderPair) (bool, error) {
		for _, saved := range pairs {
			if saved.ID == pair.ID {
				continue
			}
			for i, p := range pair.Profiles {
				for k, q := range saved.Profiles {
					if p == q && pair.Folders[i] == saved.Folders[k] {
						return false, &Fault{"busy", "folder already belongs to pair " + saved.ID}
					}
				}
			}
		}
		return false, nil
	}); err != nil {
		return nil, err
	}
	j := &bookmarkJob{pair: pair, aliases: aliases, sides: [2]Command{cmd, other}, expires: time.Now().Add(2 * time.Minute),
		summary: syncSummary{ID: rand.Text(), Pair: pair.ID, State: "pending"}}
	keep := false
	defer func() {
		if !keep {
			j.release(s)
		}
	}()
	views, err := j.read(ctx, s)
	if err != nil {
		return nil, err
	}
	plan, err := compareFolders(pair, views, req.Decisions)
	if err != nil {
		return nil, err
	}
	if len(plan.conflicts) > 0 {
		return json.Marshal(map[string]any{"state": "conflict", "conflicts": plan.conflicts})
	}
	var previews [2]json.RawMessage
	for i := range j.sides {
		j.summary.Total[i] = len(plan.edits[i])
		// The review label is for display only. Routing uses the pinned IDs.
		peer := aliases[1-i] + " (" + pair.Profiles[1-i] + ")"
		previews[i], err = j.send(ctx, s, i, "review", map[string]any{"peerProfile": peer, "revision": views[i].Revision, "edits": plan.edits[i]})
		if err != nil {
			return nil, err
		}
	}
	b := &s.bookmarks
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.active == nil {
		b.active = map[string]*bookmarkJob{}
		b.pending = map[string]*bookmarkJob{}
	}
	if len(b.active) >= 64 {
		return nil, &Fault{"busy", "sync receipt capacity reached"}
	}
	lifetime, stop := context.WithCancel(context.Background())
	j.done, j.stop = lifetime.Done(), stop
	b.active[j.summary.ID] = j
	b.pending[pair.ID] = j
	keep = true
	go j.waitForEnd(s)
	return json.Marshal(map[string]any{"previewId": j.summary.ID, "pairId": pair.ID, "sides": previews, "skipped": [2]int{views[0].Skipped, views[1].Skipped}, "expires": j.expires.UnixMilli()})
}

func (j *bookmarkJob) waitForEnd(s *Server) {
	timer := time.NewTimer(time.Until(j.expires))
	defer timer.Stop()
	select {
	case <-j.done:
		return
	case <-timer.C:
		j.endPreview(s, "expired")
	case <-j.sides[0].target.closed:
		j.endPreview(s, "cancelled")
	case <-j.sides[1].target.closed:
		j.endPreview(s, "cancelled")
	}
}

func (j *bookmarkJob) endPreview(s *Server, state string) {
	// Block the next step before waiting for an in-flight write to settle.
	// The writer owns its receipt, including any unconfirmed edit.
	j.stop()
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.summary.State == "pending" {
		j.summary.State = state
		j.finish(s)
	}
}

func (s *Server) endBookmarkPreviews(cmd Command) {
	s.bookmarks.mu.Lock()
	var pending []*bookmarkJob
	for _, job := range s.bookmarks.pending {
		if job.sides[0].Session == cmd.Session && job.sides[0].expected == cmd.expected {
			pending = append(pending, job)
		}
	}
	s.bookmarks.mu.Unlock()
	for _, job := range pending {
		job.endPreview(s, "cancelled")
	}
}

func (j *bookmarkJob) send(ctx context.Context, s *Server, i int, stage string, args map[string]any) (json.RawMessage, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if stage != "release" {
		select {
		case <-j.done:
			return nil, &Fault{"stale_preview", "start a new sync preview"}
		default:
		}
	}
	cmd := j.sides[i]
	if args == nil {
		args = map[string]any{}
	}
	args["previewId"] = j.summary.ID
	args["parentId"] = j.pair.Folders[i]
	args["cmd"] = "sync_preview"
	raw, err := json.Marshal(args)
	if err != nil {
		return nil, err
	}
	cmd.Args = raw
	cmd.stage = stage
	if stage == "scan" && i == 1 {
		cmd.stage = "sync_destination"
	}
	return s.Hub.CallResolved(ctx, cmd.target.browser, cmd)
}
func (j *bookmarkJob) read(ctx context.Context, s *Server) ([2]folderView, error) {
	var views [2]folderView
	for i, cmd := range j.sides {
		raw, err := j.send(ctx, s, i, "scan", nil)
		if cmd.expected == "" {
			s.Hub.mu.Lock()
			j.sides[i].expected = s.Hub.routes[cmd.Session].Generation
			s.Hub.mu.Unlock()
		}
		if err != nil {
			return views, err
		}
		if j.sides[i].expected == "" || json.Unmarshal(raw, &views[i]) != nil {
			return views, &Fault{"stale_session", "cannot read the folder in this session"}
		}
	}
	return views, nil
}
func (j *bookmarkJob) check(ctx context.Context, s *Server) error {
	if s.Hub.bookmarkAliases(j.pair.Profiles) != j.aliases {
		return &Fault{"stale_preview", "review both folders again after the profile rename"}
	}
	for i := range j.sides {
		if _, err := j.send(ctx, s, i, "check", nil); err != nil {
			return err
		}
	}
	return nil
}
func (j *bookmarkJob) execute(ctx context.Context, s *Server) error {
	for i := range j.sides {
		if _, err := j.send(ctx, s, i, "prepare", nil); err != nil {
			return err
		}
	}
	for i, count := range j.summary.Total {
		for next := 0; next < max(count, 1); next++ {
			if err := j.check(ctx, s); err != nil {
				return err
			}
			if count > 0 {
				j.summary.Uncertain = &[2]int{i, next}
			}
			raw, err := j.send(ctx, s, i, "step", map[string]any{"offset": next})
			if err != nil {
				return err
			}
			var step struct {
				State     string
				Confirmed []string
				Uncertain *int
			}
			if json.Unmarshal(raw, &step) != nil || step.Uncertain != nil {
				return &Fault{"outcome_unknown", "inspect the affected folder"}
			}
			j.summary.Uncertain = nil
			if step.State == "stopped" || len(step.Confirmed) != min(next+1, count) {
				return &Fault{"stale_preview", "review the changed folders"}
			}
			j.summary.Confirmed[i] = step.Confirmed
		}
	}
	if err := j.check(ctx, s); err != nil {
		return err
	}
	views, err := j.read(ctx, s)
	if err != nil {
		return err
	}
	matches, err := agreement(views)
	if err != nil {
		return err
	}
	return s.bookmarks.pairs.change(s.Config.Dir, func(pairs map[string]folderPair) (bool, error) {
		saved := j.pair
		saved.Matches = matches
		pairs[j.pair.ID] = saved
		return true, nil
	})
}
func (j *bookmarkJob) release(s *Server) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for i, side := range j.sides {
		if side.expected == "" {
			continue
		}
		_, _ = j.send(ctx, s, i, "release", nil)
	}
	temp := j.sides[1]
	if temp.expected != "" {
		temp.Action = "close_session"
		temp.Args = json.RawMessage(`{}`)
		_, _ = s.Hub.CallResolved(ctx, temp.target.browser, temp)
	}
}
func (j *bookmarkJob) finish(s *Server) {
	j.stop()
	j.release(s)
	s.bookmarks.mu.Lock()
	if s.bookmarks.pending[j.pair.ID] == j {
		delete(s.bookmarks.pending, j.pair.ID)
	}
	s.bookmarks.mu.Unlock()
	time.AfterFunc(24*time.Hour, func() {
		s.bookmarks.mu.Lock()
		delete(s.bookmarks.active, j.summary.ID)
		s.bookmarks.mu.Unlock()
	})
}
