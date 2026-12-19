/**
 * 模糊匹配 for the searchable drop-downs (朱总 2026-12-19: "下拉菜单上面应该可以搜索，模糊匹配，否则很难找到").
 * Every word typed must be found in the option; a word is found as a run of characters (best), or — for words of 3+
 * characters — as the same characters in order with others in between ("zhc" finds "ZHongCe"). Case, spaces and
 * punctuation do not matter, so "j4350" finds "MR-J4-350B". Lower score = better; null = no match.
 */
const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[\s\-_.·,，、/\\()（）]+/g, "");

export function fuzzyScore(text: string, query: string): number | null {
  const words = query.toLowerCase().normalize("NFKC").split(/\s+/).map(norm).filter(Boolean);
  if (!words.length) return 0;
  const t = norm(text);
  let score = 0;
  for (const w of words) {
    const at = t.indexOf(w);
    if (at >= 0) { score += at === 0 ? 0 : 1 + Math.min(at, 50) / 100; continue; }
    if (w.length < 3) return null;
    let i = 0, first = -1, last = -1;
    for (let k = 0; k < t.length && i < w.length; k++) if (t[k] === w[i]) { if (first < 0) first = k; last = k; i++; }
    if (i < w.length) return null;
    score += 10 + (last - first - w.length + 1); // the more scattered, the further down
  }
  return score;
}

/** The options that match, best first; the given order is kept between equals (and entirely when nothing is typed). */
export function fuzzyFilter<T>(items: T[], query: string, text: (x: T) => string): T[] {
  if (!query.trim()) return items;
  return items.map((x, i) => ({ x, i, s: fuzzyScore(text(x), query) })).filter((r) => r.s !== null).sort((a, b) => a.s! - b.s! || a.i - b.i).map((r) => r.x);
}
