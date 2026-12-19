package bridge

import (
	"crypto/rand"
	"fmt"
	"path/filepath"
	"testing"
)

func TestProfileRegistryLimit(t *testing.T) {
	h := NewHub()
	for i := range maxProfiles {
		alias := fmt.Sprintf("offline-%d", i)
		h.profiles[rand.Text()] = pairedProfile{Browser: Firefox, Peer: alias, Alias: alias}
	}
	record := bindingRecord{Version: bindingsVersion, Profiles: h.profiles}
	if err := record.validateProfiles(); err != nil {
		t.Fatal(err)
	}
	if err := h.register(&link{browser: Chrome, seal: &sealer{peer: "new"}}, nil); err == nil {
		t.Fatal("registered a profile beyond the limit")
	}
	if len(h.profiles) != maxProfiles || h.revision != 0 {
		t.Fatal("a rejected registration changed the registry")
	}
	h.profiles[rand.Text()] = pairedProfile{Browser: Chrome, Peer: "new", Alias: "new"}
	if err := record.validateProfiles(); err == nil {
		t.Fatal("loaded a registry beyond the limit")
	}
}

func TestProfileBindingsRequireConfirmation(t *testing.T) {
	path := filepath.Join(t.TempDir(), BindingsFile)
	for _, sole := range []bool{false, true} {
		if err := writeBindings(path, bindingRecord{Version: 1, Bindings: map[string]string{"task": Chrome, "missing": Chrome}}); err != nil {
			t.Fatal(err)
		}
		h := NewHub()
		h.keepBindings(path)
		l := &link{browser: Chrome, seal: &sealer{peer: "paired"}, ready: true, stale: map[string]bool{}}
		if err := h.register(l, []string{"paired"}); err != nil {
			t.Fatal(err)
		}
		h.links[l.id] = l
		g := rand.Text()
		hello := Packet{Sessions: []string{"task"}, Generations: map[string]string{"task": g}}
		h.restore(l, hello, sole)
		h.save()
		if _, err := h.selectLink("missing", Chrome, l.id); fault(err).Code != "session_profile" {
			t.Fatal("accepted unconfirmed session")
		}
		if !sole {
			if _, err := h.selectLink("task", Chrome, l.id); fault(err).Code != "session_profile" {
				t.Fatal("migrated an ambiguous session")
			}
			continue
		}
		restart := NewHub()
		restart.keepBindings(path)
		if restart.routes["task"] != (sessionRoute{l.id, g}) {
			t.Fatal("route not persisted")
		}
		hello.Generations["task"] = rand.Text()
		restart.restore(l, hello, true)
		if !l.stale["task"] || restart.routes["task"].Generation != g {
			t.Fatal("accepted a different generation")
		}
	}
}

func TestGenerationMustBelongToHello(t *testing.T) {
	for _, g := range []map[string]string{{"task": "bad"}, {"other": rand.Text()}} {
		if checkHello(Packet{Sessions: []string{"task"}, Generations: g}, Chrome) == "" {
			t.Fatal("accepted invalid generation")
		}
	}
}
