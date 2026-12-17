package bridge

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

type directory struct {
	*os.Root
	info os.FileInfo
}

func openDirectory(path string) (*directory, error) {
	denied := &Fault{"directory_unavailable", "choose an accessible local directory"}
	if !filepath.IsAbs(path) || strings.HasPrefix(filepath.ToSlash(path), "//") || path != filepath.Clean(path) || filepath.Dir(path) == path {
		return nil, denied
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil || real != path {
		return nil, denied
	}
	root, err := os.OpenRoot(real)
	if err != nil {
		return nil, denied
	}
	info, err := root.Stat(".")
	if err != nil {
		root.Close()
		return nil, denied
	}
	return &directory{root, info}, nil
}

func (root *directory) file(path string) (os.FileInfo, string) {
	rel, err := filepath.Rel(root.Name(), path)
	if err != nil || !filepath.IsLocal(rel) || path != filepath.Clean(path) {
		return nil, "outside"
	}
	part := ""
	for _, name := range strings.Split(rel, string(filepath.Separator)) {
		part = filepath.Join(part, name)
		info, err := root.Lstat(part)
		if errors.Is(err, os.ErrNotExist) && part == rel {
			return nil, "missing"
		}
		if errors.Is(err, os.ErrPermission) {
			return nil, "denied"
		}
		if err != nil {
			return nil, "unavailable"
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, "outside"
		}
		if part == rel && info.Mode().IsRegular() {
			return info, "present"
		}
		if !info.IsDir() {
			return nil, "unsupported"
		}
	}
	return nil, "unsupported"
}

type localMatch struct {
	CandidateID string `json:"candidateId"`
	URL         string `json:"url"`
	Size        int64  `json:"size"`
	Modified    int64  `json:"modified"`
	file        os.FileInfo
	path        string
}
type localItem struct {
	BookmarkID string       `json:"bookmarkId"`
	Status     string       `json:"status"`
	Candidates []localMatch `json:"candidates"`
	More       bool         `json:"more"`
	old        *url.URL
}
type fileScan struct {
	Items          []localItem `json:"items"`
	Visited        int         `json:"visited"`
	Skipped        int         `json:"skipped"`
	Inaccessible   int         `json:"inaccessible"`
	Partial        bool        `json:"partial"`
	source, search os.FileInfo
}
type fileInput struct {
	Source string
	Search string
	Links  []struct{ BookmarkID, URL string }
}

func localFileURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "file" || u.Host != "" || u.User != nil || u.Opaque != "" || u.ForceQuery || u.RawQuery != "" {
		return nil
	}
	if !strings.HasPrefix(u.Path, "/") || strings.HasPrefix(u.Path, "//") || !utf8.ValidString(u.Path) || strings.ContainsRune(u.Path, 0) {
		return nil
	}
	// Parse keeps noncanonical input in RawPath. EscapedPath can rebuild it
	// from Path and lose a separator introduced during decoding.
	if u.RawPath != "" && strings.Count(u.RawPath, "/") != strings.Count(u.Path, "/") {
		return nil
	}
	return u
}

func inspectFiles(ctx context.Context, input fileInput) (*fileScan, error) {
	source, err := openDirectory(input.Source)
	if err != nil {
		return nil, err
	}
	defer source.Close()
	search, err := openDirectory(input.Search)
	if err != nil {
		return nil, err
	}
	defer search.Close()
	report := &fileScan{source: source.info, search: search.info, Items: []localItem{}}
	missing := map[string][]int{}
	for i, link := range input.Links {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		item := localItem{BookmarkID: link.BookmarkID, Status: "unsupported", Candidates: []localMatch{}}
		if u := localFileURL(link.URL); u != nil {
			_, item.Status = source.file(u.Path)
			if item.Status == "missing" {
				item.old = u
				name := filepath.Base(u.Path)
				missing[name] = append(missing[name], i)
			}
		}
		report.Items = append(report.Items, item)
	}
	if len(missing) == 0 {
		return report, nil
	}
	queue := []string{"."}
	for len(queue) > 0 {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		path := queue[0]
		queue = queue[1:]
		dir, err := search.Open(path)
		if err != nil {
			report.Inaccessible++
			continue
		}
		entries, err := dir.ReadDir(5001 - report.Visited)
		dir.Close()
		if err != nil && err != io.EOF {
			report.Inaccessible++
		}
		for _, entry := range entries {
			if report.Visited == 5000 {
				report.Partial = true
				return report, nil
			}
			report.Visited++
			rel := filepath.Join(path, entry.Name())
			if entry.Type()&os.ModeSymlink != 0 || !utf8.ValidString(entry.Name()) {
				report.Skipped++
				continue
			}
			if entry.IsDir() {
				queue = append(queue, rel)
				continue
			}
			if !entry.Type().IsRegular() {
				report.Skipped++
				continue
			}
			indexes := missing[entry.Name()]
			if len(indexes) == 0 {
				continue
			}
			abs := filepath.Join(input.Search, rel)
			info, state := search.file(abs)
			if state != "present" || info.Mode().Perm()&0444 == 0 {
				report.Inaccessible++
				continue
			}
			for _, index := range indexes {
				item := &report.Items[index]
				if len(item.Candidates) >= 5 {
					item.More = true
					continue
				}
				u := url.URL{Scheme: "file", Path: abs, Fragment: item.old.Fragment, RawFragment: item.old.RawFragment}
				item.Candidates = append(item.Candidates, localMatch{CandidateID: rand.Text(), URL: u.String(), Size: info.Size(), Modified: info.ModTime().UnixMilli(), file: info, path: abs})
			}
		}
	}
	report.Partial = report.Inaccessible > 0
	return report, nil
}

func (scan *fileScan) valid(input fileInput, bookmark, candidate string) bool {
	source, err := openDirectory(input.Source)
	if err != nil {
		return false
	}
	defer source.Close()
	search, err := openDirectory(input.Search)
	if err != nil {
		return false
	}
	defer search.Close()
	if !os.SameFile(source.info, scan.source) || !os.SameFile(search.info, scan.search) {
		return false
	}
	for _, item := range scan.Items {
		if item.BookmarkID != bookmark || item.old == nil {
			continue
		}
		if _, state := source.file(item.old.Path); state != "missing" {
			return false
		}
		for _, match := range item.Candidates {
			if candidate != match.CandidateID {
				continue
			}
			info, state := search.file(match.path)
			return state == "present" && os.SameFile(info, match.file) && info.ModTime().Equal(match.file.ModTime()) && info.Size() == match.Size && info.Mode() == match.file.Mode()
		}
	}
	return false
}
