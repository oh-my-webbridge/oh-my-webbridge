package bridge

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
)

// Peer is the fingerprint of the enrolled key verified on this connection.
// Only the daemon's private binding record associates it with a local ID.
type pairedProfile struct {
	Browser string `json:"browser"`
	Peer    string `json:"peer"`
	Alias   string `json:"alias"`
}

type sessionRoute struct {
	Profile    string `json:"profile"`
	Generation string `json:"generation,omitempty"`
}

var profileAlias = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,47}$`)
var opaqueID = regexp.MustCompile(`^[A-Z2-7]{26}$`)

// Each browser can retain its paired profiles plus an offline owner per session.
const maxProfiles = 2 * (maxPeerKeys + MaxSessions)

func (r *bindingRecord) validateProfiles() error {
	if len(r.Profiles) > maxProfiles {
		return errors.New("too many saved profiles")
	}
	if (r.Version == 1 && (len(r.Profiles) > 0 || len(r.Routes) > 0)) || (r.Version == bindingsVersion && len(r.Profiles) == 0) {
		return errors.New("profile records do not match the bindings version")
	}
	aliases, peers := map[string]bool{}, map[string]bool{}
	for id, p := range r.Profiles {
		if !opaqueID.MatchString(id) || (p.Browser != Chrome && p.Browser != Firefox) || !profileAlias.MatchString(p.Alias) || aliases[p.Alias] || p.Peer == "" || peers[p.Browser+p.Peer] {
			return errors.New("invalid or duplicate profile")
		}
		aliases[p.Alias], peers[p.Browser+p.Peer] = true, true
	}
	for name, route := range r.Routes {
		p, ok := r.Profiles[route.Profile]
		if !ok || r.Bindings[name] != p.Browser || (route.Generation != "" && !opaqueID.MatchString(route.Generation)) {
			return errors.New("invalid session route")
		}
	}
	return nil
}

func (h *Hub) profileID(alias string) string {
	for id, p := range h.profiles {
		if p.Alias == alias || id == alias {
			return id
		}
	}
	return ""
}

func (h *Hub) register(l *link, enrolled []string) error {
	l.id = l.browser
	if l.seal == nil {
		if h.live(l.browser) != nil {
			return &Fault{"browser_busy", "browser already connected"}
		}
		if h.hasPaired(l.browser) {
			return &Fault{"browser_busy", "connect the paired extension for this browser"}
		}
		return nil
	}
	if h.links[l.browser] != nil {
		return &Fault{"browser_busy", "browser already connected"}
	}
	for id, p := range h.profiles {
		if p.Browser == l.browser && p.Peer == l.seal.peer {
			l.id = id
			return nil
		}
	}
	for id, p := range h.profiles {
		if p.Browser != l.browser || h.links[id] != nil || slices.Contains(enrolled, p.Peer) {
			continue
		}
		used := false
		for _, r := range h.routes {
			if r.Profile == id {
				used = true
				break
			}
		}
		if !used {
			delete(h.profiles, id)
		}
	}
	if len(h.profiles) >= maxProfiles {
		return &Fault{"busy", "profile registry is full"}
	}
	l.id = rand.Text()
	alias := l.browser + "-" + strings.ToLower(l.id[:8])
	for h.profileID(alias) != "" {
		alias = l.browser + "-" + strings.ToLower(rand.Text()[:8])
	}
	h.profiles[l.id] = pairedProfile{Browser: l.browser, Peer: l.seal.peer, Alias: alias}
	h.revision++
	return nil
}

// pin resolves an alias once. A disconnect or rename cannot send a later
// artifact read, cleanup or browser action to another installation.
func (h *Hub) pin(cmd *Command) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	l, err := h.selectLink(cmd.Session, cmd.Browser, cmd.Profile)
	if err != nil {
		return "", err
	}
	cmd.target = l
	cmd.expected = h.routes[cmd.Session].Generation
	if l.seal != nil && cmd.Profile != "" {
		cmd.Profile = l.id
	}
	return l.browser, nil
}

func (h *Hub) selectLink(name, browser, alias string) (*link, error) {
	bound := h.bindings[name]
	owner := h.routes[name].Profile
	if alias != "" {
		id := h.profileID(alias)
		if id == "" {
			return nil, &Fault{"invalid_args", "unknown profile"}
		}
		if owner != "" && owner != id {
			return nil, &Fault{"session_profile", "session belongs to a different profile"}
		}
		if browser != "" && browser != h.profiles[id].Browser {
			return nil, &Fault{"session_browser", "profile belongs to a different browser"}
		}
		owner, browser = id, h.profiles[id].Browser
	}
	if browser != "" && bound != "" && bound != browser {
		return nil, &Fault{"session_browser", "session is bound to " + bound + "; close_session first to use it in " + browser}
	}
	if bound != "" {
		browser = bound
		if h.routes[name].Profile == "" && (owner != "" || h.hasPaired(browser)) {
			return nil, &Fault{"session_profile", "connect the original profile, then use omw profiles list and omw profiles bind ID SESSION"}
		}
	}
	if owner != "" {
		if l := h.links[owner]; l != nil && l.ready {
			return l, nil
		}
		return nil, offline(browser)
	}
	if browser == "" {
		if h.live(Chrome) != nil {
			browser = Chrome
		} else if h.live(Firefox) != nil {
			browser = Firefox
		} else {
			return nil, &Fault{"browser_offline", "connect the extension using omw connection"}
		}
	}
	var only *link
	for _, l := range h.links {
		if l.browser != browser || !l.ready {
			continue
		}
		if only != nil {
			return nil, &Fault{"ambiguous_profile", "select a profile with --profile"}
		}
		only = l
	}
	if only == nil {
		return nil, offline(browser)
	}
	return only, nil
}

func (h *Hub) hasPaired(browser string) bool {
	for _, p := range h.profiles {
		if p.Browser == browser {
			return true
		}
	}
	return false
}

func (s *Server) profiles(w http.ResponseWriter, r *http.Request) {
	h := s.Hub
	if r.Method == http.MethodPost {
		var req struct {
			ID      string `json:"id"`
			Alias   string `json:"alias"`
			Session string `json:"session"`
		}
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
		d.DisallowUnknownFields()
		if d.Decode(&req) != nil || d.Decode(&struct{}{}) != io.EOF || (req.Session == "" && !profileAlias.MatchString(req.Alias)) || (req.Session != "" && (!validSession(req.Session) || req.Alias != "")) {
			replyError(w, "", &Fault{"invalid_args", "expected a profile ID with a session name or a lowercase alias of up to 48 characters"})
			return
		}
		h.mu.Lock()
		p, ok := h.profiles[req.ID]
		if !ok || (h.profileID(req.Alias) != "" && p.Alias != req.Alias) {
			h.mu.Unlock()
			replyError(w, "", &Fault{"invalid_args", "unknown profile ID or alias already in use"})
			return
		}
		if req.Session != "" {
			l := h.links[req.ID]
			if l == nil || !l.ready || h.bindings[req.Session] != p.Browser || h.routes[req.Session].Profile != "" {
				h.mu.Unlock()
				replyError(w, "", &Fault{"session_profile", "select a connected profile and an unresolved session"})
				return
			}
			generation, reported := l.reported[req.Session]
			if !reported {
				h.mu.Unlock()
				replyError(w, "", &Fault{"session_profile", "profile did not report this session"})
				return
			}
			h.routes[req.Session] = sessionRoute{req.ID, generation}
		} else {
			p.Alias = req.Alias
			h.profiles[req.ID] = p
		}
		h.revision++
		revision := h.revision
		h.mu.Unlock()
		h.save()
		h.mu.Lock()
		saved := h.saved >= revision
		h.mu.Unlock()
		if !saved {
			replyError(w, "", &Fault{"internal", "profile change took effect in memory but could not be saved"})
			return
		}
	}
	type item struct {
		ID        string `json:"id"`
		Alias     string `json:"alias"`
		Browser   string `json:"browser"`
		Connected bool   `json:"connected"`
	}
	h.mu.Lock()
	rows := make([]item, 0, len(h.profiles))
	for id, p := range h.profiles {
		l := h.links[id]
		rows = append(rows, item{id, p.Alias, p.Browser, l != nil && l.ready})
	}
	h.mu.Unlock()
	slices.SortFunc(rows, func(a, b item) int { return strings.Compare(a.Alias, b.Alias) })
	jsonOut(w, 200, rows)
}
