package sheet

import "slices"

// lines are values of whole rows or columns, such as their sizes. Neighbors with the same
// one are together, and the zero value stands for none.
type lines[T comparable] []span[T]

type span[T comparable] struct {
	first, last int
	value       T
}

func (l lines[T]) at(n int) (none T) {
	for _, s := range l {
		if n >= s.first && n <= s.last {
			return s.value
		}
	}
	return none
}

// update changes the values from first to last.
func (l lines[T]) update(first, last int, change func(T) T) lines[T] {
	var found lines[T]
	next := first // the first one that is not done
	add := func(first, last int, v T) {
		if first <= last {
			found = append(found, span[T]{first, last, v})
		}
	}
	var none T
	for _, s := range l {
		add(s.first, min(s.last, first-1), s.value)
		if from, to := max(s.first, first), min(s.last, last); from <= to {
			add(next, from-1, change(none))
			add(from, to, change(s.value))
			next = to + 1
		}
		if s.first > last {
			add(next, last, change(none))
			next = last + 1
		}
		add(max(s.first, last+1), s.last, s.value)
	}
	add(next, last, change(none))
	return found.joined()
}

func (l lines[T]) joined() (found lines[T]) {
	var none T
	for _, s := range l {
		switch at := len(found) - 1; {
		case s.value == none:
		case at >= 0 && found[at].last == s.first-1 && found[at].value == s.value:
			found[at].last = s.last
		default:
			found = append(found, s)
		}
	}
	return found
}

func (l lines[T]) moved(m move, end int) (found lines[T]) {
	for _, s := range l {
		var left bool
		if s.first, s.last, left = m.lines(s.first, s.last, end); left {
			found = append(found, s)
		}
	}
	return found.joined()
}

// mergeLines asks pick about each part that is the same in all three.
func mergeLines[T comparable](base, first, second lines[T], pick func(base, first, second T) T) (found lines[T]) {
	starts := []int{}
	for _, s := range slices.Concat(base, first, second) {
		starts = append(starts, s.first, s.last+1)
	}
	slices.Sort(starts)
	starts = slices.Compact(starts)
	for i, at := range starts[:max(0, len(starts)-1)] {
		found = append(found, span[T]{at, starts[i+1] - 1, pick(base.at(at), first.at(at), second.at(at))})
	}
	return found.joined()
}
