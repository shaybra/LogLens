import type { LogTemplate, MatchResult } from './types';

/** Templates sharing at least one rare-ish word with the input get scored fully. */
const MAX_CANDIDATES = 500;

/**
 * Matches a runtime log line (or multi-line block) against indexed templates.
 *
 * Two stages: an inverted word index narrows the field to templates sharing
 * literal words with the input, then each candidate is scored by finding its
 * fragments in order inside the input. Rebuilt whenever the index changes;
 * construction is O(total fragment text) and cheap relative to parsing.
 */
export class LogMatcher {
  /** word -> indices into templates */
  private readonly wordIndex = new Map<string, number[]>();

  constructor(private readonly templates: LogTemplate[]) {
    for (let i = 0; i < templates.length; i++) {
      for (const word of wordsOf(templates[i].fragments.join(' '))) {
        let bucket = this.wordIndex.get(word);
        if (!bucket) {
          this.wordIndex.set(word, (bucket = []));
        }
        bucket.push(i);
      }
    }
  }

  get size(): number {
    return this.templates.length;
  }

  match(input: string, limit = 20, minScore = 0.35): MatchResult[] {
    const candidates = this.candidateIds(input);
    const results: MatchResult[] = [];
    for (const id of candidates) {
      const result = scoreTemplate(this.templates[id], input);
      if (result && result.score >= minScore) {
        results.push(result);
      }
    }
    results.sort((a, b) => b.score - a.score);
    return dedupe(results).slice(0, limit);
  }

  /** IDs to score: word-index hits ranked by rarity-weighted overlap, else everything. */
  private candidateIds(input: string): Iterable<number> {
    const hits = new Map<number, number>();
    for (const word of wordsOf(input)) {
      const bucket = this.wordIndex.get(word);
      if (!bucket || bucket.length === 0) continue;
      // Rare words are far more discriminating than ubiquitous ones.
      const weight = 1 / Math.log2(2 + bucket.length);
      for (const id of bucket) {
        hits.set(id, (hits.get(id) ?? 0) + weight);
      }
    }
    if (hits.size === 0) {
      // Input shares no words with any template (e.g. purely numeric/punctuation
      // formats). Brute-force scoring is still fast: one indexOf pass per template.
      return this.templates.keys();
    }
    return [...hits.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_CANDIDATES)
      .map(([id]) => id);
  }
}

/**
 * Find the template's fragments in order inside the input. Score blends how
 * much of the template was found with how much of the input it explains.
 */
function scoreTemplate(template: LogTemplate, input: string): MatchResult | undefined {
  const exact = fragmentsInOrder(template.fragments, input, false);
  const folded =
    exact.matched === template.fragments.length
      ? exact
      : fragmentsInOrder(template.fragments, input, true);
  // Case-insensitive rescue is discounted so exact-case matches always win ties.
  const best =
    folded.matchedChars * 0.9 > exact.matchedChars
      ? { ...folded, matchedChars: folded.matchedChars * 0.9 }
      : exact;
  if (best.matched === 0) return undefined;

  let totalChars = 0;
  for (const f of template.fragments) totalChars += f.length;
  const templateCoverage = best.matchedChars / totalChars;
  const inputCoverage = Math.min(1, best.matchedChars / Math.max(1, input.trim().length));
  return {
    template,
    score: 0.75 * templateCoverage + 0.25 * inputCoverage,
    matchedFragments: best.matched,
  };
}

function fragmentsInOrder(
  fragments: string[],
  input: string,
  caseFold: boolean
): { matched: number; matchedChars: number } {
  const haystack = caseFold ? input.toLowerCase() : input;
  let pos = 0;
  let matched = 0;
  let matchedChars = 0;
  for (const fragment of fragments) {
    const needle = caseFold ? fragment.toLowerCase() : fragment;
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) continue;
    pos = idx + needle.length;
    matched++;
    matchedChars += needle.length;
  }
  return { matched, matchedChars };
}

function wordsOf(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []);
}

/** Multiple templates can sit on one line (macro chains); keep the best per location. */
function dedupe(results: MatchResult[]): MatchResult[] {
  const seen = new Set<string>();
  const out: MatchResult[] = [];
  for (const r of results) {
    const key = `${r.template.file}:${r.template.line}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}
