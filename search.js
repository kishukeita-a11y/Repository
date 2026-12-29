"use strict";
// 検索文の決まりは、Mac側の store.py の build_where と同じ
const fold = (text) => text.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const splitQuery = (query) => query.normalize("NFKC").match(/-?(?:[A-Za-z]+:)?"[^"]*"|\S+/g) || [];

function dateBound(value, end) {
  const match = /^(\d{4})(?:[-/](\d{1,2}))?(?:[-/](\d{1,2}))?$/.exec(value);
  if (!match) return null;
  const [y, m, d] = match.slice(1).map((g) => (g ? Number(g) : 0));
  const start = new Date(y, (m || 1) - 1, d || 1);
  if (start.getMonth() !== (m || 1) - 1 || start.getDate() !== (d || 1)) return null;
  const date = !end ? start : d ? new Date(y, m - 1, d + 1) : m ? new Date(y, m, 1) : new Date(y + 1, 0, 1);
  return date.toISOString().replace(".000Z", "Z");
}

function searchText(b) {
  const quoted = b.quoted || {};
  return fold([b.text, b.author_name, `@${b.author_handle}`, b.note, quoted.text, quoted.author_name, quoted.author_handle,
    ...b.links.flatMap((l) => [l.url, l.title]), ...b.media.map((m) => m.alt),
    ...b.tags.filter((t) => !b.auto_tags.includes(t)).map((t) => `#${t}`)].filter(Boolean).join("\n"));
}

const HAS = {
  image: (b) => b.media.some((m) => m.type === "photo"), video: (b) => b.media.some((m) => m.type === "video"),
  link: (b) => b.links.length > 0, note: (b) => Boolean(b.note), tag: (b) => b.tags.length > 0,
};

function buildFilter(query) {
  const tests = [], warnings = [];
  for (const token of splitQuery(query)) {
    const negate = token.startsWith("-") && token.length > 1;
    const body = negate ? token.slice(1) : token;
    const at = body.indexOf(":");
    const key = at < 0 ? "" : body.slice(0, at).toLowerCase();
    const value = at < 0 ? "" : body.slice(at + 1).replace(/^"+|"+$/g, "");
    let test;
    if (["from", "tag", "has", "since", "until"].includes(key)) {
      if (!value) continue;
      const lower = value.toLowerCase();
      if (key === "from") test = (b) => b.author_handle.toLowerCase() === lower.replace(/^@+/, "");
      else if (key === "tag") test = (b) => b.tags.some((t) => t.toLowerCase() === lower.replace(/^#+/, "").replace(/\s+/g, "_"));
      else if (key === "has") {
        test = Object.hasOwn(HAS, lower) ? HAS[lower] : null;
        if (!test) { warnings.push("has: に使えるのは image / video / link / note / tag です"); continue; }
      } else {
        const bound = dateBound(value, key === "until");
        if (!bound) { warnings.push(`${key}: の日付は 2025-04-01 / 2025-04 / 2025 の形で入力してください`); continue; }
        test = key === "since" ? (b) => (b.created_at || "") >= bound : (b) => (b.created_at || "") < bound;
      }
    } else {
      const word = fold(body.replace(/^"+|"+$/g, ""));
      if (!word) continue;
      test = (b) => b.search.includes(word);
    }
    tests.push(negate ? (b) => !test(b) : test);
  }
  return { test: (b) => tests.every((t) => t(b)), warnings };
}

const SORTS = {
  saved: () => 0,
  newest: (a, b) => (b.created_at || "").localeCompare(a.created_at || ""),
  oldest: (a, b) => (a.created_at || "9").localeCompare(b.created_at || "9"),
  likes: (a, b) => (b.likes ?? -1) - (a.likes ?? -1),
};

if (typeof module !== "undefined") module.exports = { buildFilter, searchText, SORTS, splitQuery };
