package services

import (
	"context"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"diffscope/internal/execpath"
)

// MaxSearchResults caps matches per search so huge result sets can't freeze
// the UI.
const MaxSearchResults = 20_000

// previewWidth is how many characters of a long line we show around a match.
const previewWidth = 300

// SearchService searches across all roots and streams results to the frontend.
//
// Flow: the frontend calls Start(query) and gets back a search ID straight
// away. The search runs in the background and sends "search:results" events
// in small batches as matches are found, then one "search:done" event.
// Starting a new search cancels the previous one.
type SearchService struct {
	state *State
	emit  Emitter

	mu      sync.Mutex
	counter int
	cancel  context.CancelFunc
	current string
}

func NewSearchService(state *State, emit Emitter) *SearchService {
	return &SearchService{state: state, emit: emit}
}

// Query is what the search panel sends.
type Query struct {
	Text          string   `json:"text"`
	Regex         bool     `json:"regex"`
	CaseSensitive bool     `json:"caseSensitive"`
	WholeWord     bool     `json:"wholeWord"`
	Include       []string `json:"include"` // glob patterns, e.g. "*.go", "src/**"
	Exclude       []string `json:"exclude"`
	Roots         []string `json:"roots"` // root IDs to search; empty = all
}

// Match is one hit. Col and Len count UTF-16 code units, which is how
// JavaScript (and CodeMirror) measure string positions.
type Match struct {
	RootID     string `json:"rootId"`
	Path       string `json:"path"`
	Line       int    `json:"line"` // 1-based
	Col        int    `json:"col"`  // 0-based, within the full line
	Len        int    `json:"len"`
	Preview    string `json:"preview"`
	PreviewCol int    `json:"previewCol"` // where the match starts inside Preview
}

type SearchBatch struct {
	ID      string  `json:"id"`
	Matches []Match `json:"matches"`
}

type SearchDone struct {
	ID        string `json:"id"`
	Total     int    `json:"total"`
	Truncated bool   `json:"truncated"`
	ElapsedMs int64  `json:"elapsedMs"`
	Engine    string `json:"engine"` // "ripgrep" or "built-in"
}

type SearchError struct {
	ID      string `json:"id"`
	Message string `json:"message"`
}

// Start begins a search and returns its ID.
func (s *SearchService) Start(q Query) string {
	s.mu.Lock()
	if s.cancel != nil {
		s.cancel()
	}
	s.counter++
	id := "s" + strconv.Itoa(s.counter)
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel, s.current = cancel, id
	s.mu.Unlock()

	go s.run(ctx, id, q)
	return id
}

// Cancel stops a running search.
func (s *SearchService) Cancel(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.current == id && s.cancel != nil {
		s.cancel()
	}
}

// Engine reports which search engine will be used.
func (s *SearchService) Engine() string {
	if _, err := execpath.Find("rg"); err == nil {
		return "ripgrep"
	}
	return "built-in"
}

func (s *SearchService) run(ctx context.Context, id string, q Query) {
	start := time.Now()
	if q.Text == "" {
		s.emit(EvSearchDone, SearchDone{ID: id, Engine: s.Engine()})
		return
	}
	roots := s.selectedRoots(q.Roots)
	rgPath, rgErr := execpath.Find("rg")
	engine := "built-in"
	if rgErr == nil {
		engine = "ripgrep"
	}

	// Results from all roots flow into one channel; a collector groups them
	// into batches so we send ~20 events per second rather than thousands.
	results := make(chan Match, 512)
	var total atomic.Int64
	var truncated atomic.Bool
	ctx, stop := context.WithCancel(ctx)
	defer stop()

	// add is what each searcher calls for every match. It returns false once
	// the result cap is hit, which tells the searcher to stop.
	add := func(m Match) bool {
		if total.Add(1) > MaxSearchResults {
			truncated.Store(true)
			stop()
			return false
		}
		select {
		case results <- m:
			return true
		case <-ctx.Done():
			return false
		}
	}

	var wg sync.WaitGroup
	var errOnce sync.Once
	for _, root := range roots {
		wg.Add(1)
		go func(root Root) {
			defer wg.Done()
			var err error
			if rgErr == nil {
				err = searchRipgrep(ctx, rgPath, root, q, add)
			} else {
				err = searchNative(ctx, root, s.state.Matcher(root.ID), q, add)
			}
			if err != nil && ctx.Err() == nil {
				errOnce.Do(func() { s.emit(EvSearchError, SearchError{ID: id, Message: err.Error()}) })
			}
		}(root)
	}
	go func() { wg.Wait(); close(results) }()

	batch := make([]Match, 0, 200)
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	flush := func() {
		if len(batch) > 0 {
			s.emit(EvSearchResults, SearchBatch{ID: id, Matches: batch})
			batch = make([]Match, 0, 200)
		}
	}
loop:
	for {
		select {
		case m, ok := <-results:
			if !ok {
				break loop
			}
			batch = append(batch, m)
			if len(batch) >= 200 {
				flush()
			}
		case <-ticker.C:
			flush()
		}
	}
	flush()

	n := int(total.Load())
	if n > MaxSearchResults {
		n = MaxSearchResults
	}
	// If the user started a different search meanwhile, this one was
	// cancelled: don't send "done" for it.
	s.mu.Lock()
	stillCurrent := s.current == id
	s.mu.Unlock()
	if stillCurrent {
		s.emit(EvSearchDone, SearchDone{ID: id, Total: n, Truncated: truncated.Load(), ElapsedMs: time.Since(start).Milliseconds(), Engine: engine})
	}
}

func (s *SearchService) selectedRoots(ids []string) []Root {
	all := s.state.Roots()
	if len(ids) == 0 {
		return all
	}
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	var out []Root
	for _, r := range all {
		if want[r.ID] {
			out = append(out, r)
		}
	}
	return out
}

// makeMatch builds a Match from a line and the byte range of the hit,
// converting to UTF-16 positions and trimming very long lines.
func makeMatch(rootID, path string, lineNo int, line string, start, end int) Match {
	if start < 0 || end > len(line) || start > end {
		start, end = 0, 0
	}
	col := utf16Len(line[:start])
	length := utf16Len(line[start:end])

	preview, pcol := line, col
	if utf8.RuneCountInString(line) > previewWidth {
		// Show some context before the match, then cut.
		from := start
		for back := 0; from > 0 && back < 40; back++ {
			_, size := utf8.DecodeLastRuneInString(line[:from])
			from -= size
		}
		to := from
		for n := 0; to < len(line) && n < previewWidth; n++ {
			_, size := utf8.DecodeRuneInString(line[to:])
			to += size
		}
		preview = line[from:to]
		pcol = utf16Len(line[from:start])
		if from > 0 {
			preview, pcol = "…"+preview, pcol+1
		}
	}
	return Match{RootID: rootID, Path: path, Line: lineNo, Col: col, Len: length, Preview: preview, PreviewCol: pcol}
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		n += len(utf16.Encode([]rune{r}))
	}
	return n
}
