"use strict";
const $ = (id) => document.getElementById(id);
const PAGE = 30;
let posts = [], found = [], shown = 0, seen = "", loadedAt = 0;

function el(name, props = {}, ...children) {
  const node = document.createElement(name);
  for (const [key, value] of Object.entries(props)) key.startsWith("aria-") ? node.setAttribute(key, value) : (node[key] = value);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

// ---- 鍵 ----
// 合言葉そのものは残さず、取り出せない形の鍵だけをこの端末に保存する
function store(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("x-bookmarks", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction("keys", mode), request = run(tx.objectStore("keys"));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

// data.bin = "XBM1" + ソルト16 + ナンス12 + AES-256-GCMの暗号文とタグ。最初の20バイトも改ざん検知の対象
const parts = (file) => ({ head: file.slice(0, 20), salt: file.slice(4, 20), nonce: file.slice(20, 32), body: file.slice(32) });
async function deriveKey(pass, salt) {
  const clean = pass.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(clean), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
}
async function decrypt(file, key) {
  const { head, nonce, body } = parts(file);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: head }, key, body));
  const updated = new Date(Number(new DataView(plain.buffer).getBigUint64(0)) * 1000);
  const text = await new Response(new Blob([plain.slice(8)]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return { updated, ...JSON.parse(text) };
}

// ---- 読み込み ----
let file = null;
async function download() {
  const response = await fetch("data.bin", { cache: "no-cache" });
  if (!response.ok) throw new Error(response.status === 404 ? "まだデータがありません。少し待ってから開き直してください。" : `データを読み込めませんでした（${response.status}）`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 60 || String.fromCharCode(...bytes.slice(0, 4)) !== "XBM1") throw new Error("データの形式が違います。Macのアプリを更新してください。");
  return bytes;
}
function showLock(message) {
  $("app").hidden = $("message").hidden = true;
  $("lock").hidden = false;
  if (message) $("lock-message").textContent = message;
}
function showPosts(data) {
  posts = data.bookmarks.map((b) => ({ ...b, search: searchText(b) }));
  $("updated").textContent = `${data.updated.toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" })} 時点の内容（閲覧のみ）`;
  $("lock").hidden = $("message").hidden = true;
  $("app").hidden = false;
  drawFilters();
  search();
}
async function load() {
  loadedAt = Date.now();
  file = await download();
  const mark = hex(file.slice(4, 32));
  if (mark === seen) return;
  const salt = hex(parts(file).salt);
  const saved = await store("readonly", (s) => s.get("key")).catch(() => null);
  if (!saved) return showLock();
  if (saved.salt !== salt) return showLock("合言葉が変わりました。Macのアプリに表示されている新しい合言葉を入れてください。");
  const data = await decrypt(file, saved.key);
  seen = mark;
  showPosts(data);
}
function fail(error) {
  if (posts.length) return;
  $("message").textContent = error instanceof TypeError ? "通信できませんでした。電波の状態を確かめて開き直してください。" : error.message;
  $("message").hidden = false;
}

$("lock").onsubmit = async (e) => {
  e.preventDefault();
  const button = $("lock").querySelector("button");
  button.disabled = true;
  $("lock-message").textContent = "確かめています…";
  try {
    const { salt } = parts(file);
    const key = await deriveKey($("pass").value, salt);
    let data;
    try { data = await decrypt(file, key); } catch (error) {
      if (error.name !== "OperationError") throw new Error("このブラウザでは開けません。iPhoneはiOS 16.4以降が必要です。");
      throw new Error("合言葉が違います。");
    }
    $("pass").value = "";
    seen = hex(file.slice(4, 32));
    await store("readwrite", (s) => s.put({ salt: hex(salt), key }, "key")).catch(() => {}); // 保存できなくても見られる
    showPosts(data);
  } catch (error) {
    $("lock-message").textContent = error.message;
  } finally {
    button.disabled = false;
  }
};
$("forget").onclick = async () => {
  await store("readwrite", (s) => s.delete("key")).catch(() => {});
  posts = []; found = []; seen = "";
  $("results").replaceChildren();
  $("filters").replaceChildren();
  showLock("合言葉を消しました。見るにはもう一度入れてください。");
};

// ---- 絞り込み ----
const tokens = () => splitQuery($("q").value);
const hasToken = (token) => tokens().some((t) => t.toLowerCase() === token.toLowerCase());
function toggle(token) {
  const rest = tokens().filter((t) => t.toLowerCase() !== token.toLowerCase());
  $("q").value = (hasToken(token) ? rest : [...rest, token]).join(" ");
  search();
  scrollTo(0, 0);
}
function chip(token, label, count) {
  const button = el("button", { type: "button", className: "chip", onclick: () => toggle(token) }, label, count != null && el("span", { textContent: ` ${count}` }));
  button.dataset.token = token;
  return button;
}
function countBy(list) {
  const counts = new Map();
  for (const key of list) counts.set(key, (counts.get(key) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}
function drawFilters() {
  const names = new Map(posts.map((b) => [b.author_handle, b.author_name]));
  const group = (title, chips) => chips.length && el("section", {}, el("h2", { textContent: title }), el("div", { className: "chips" }, ...chips));
  $("filters").replaceChildren(...[
    group("内容", [["has:image", "画像あり"], ["has:video", "動画あり"], ["has:link", "リンクあり"], ["has:note", "メモあり"], ["-has:tag", "タグなし"]].map((x) => chip(...x))),
    group("タグ", countBy(posts.flatMap((b) => b.tags)).map(([t, n]) => chip(`tag:${t}`, `#${t}`, n))),
    group("多い投稿者", countBy(posts.map((b) => b.author_handle).filter(Boolean)).slice(0, 12).map(([h, n]) => chip(`from:${h}`, names.get(h) || `@${h}`, n))),
  ].filter(Boolean));
}
$("open-filters").onclick = () => {
  $("filters").hidden = !$("filters").hidden;
  $("open-filters").setAttribute("aria-expanded", String(!$("filters").hidden));
};

// ---- 一覧 ----
const link = (href, ...children) => el("a", { href, target: "_blank", rel: "noopener noreferrer" }, ...children);
function card(b) {
  const text = el("p", { className: "text clip", textContent: b.text || "（本文なし）" });
  const node = el("article", {},
    el("div", { className: "who" }, el("button", { type: "button", onclick: () => toggle(`from:${b.author_handle}`) }, el("b", { textContent: b.author_name || b.author_handle }), ` @${b.author_handle}`)), text);
  requestAnimationFrame(() => {
    if (text.scrollHeight > text.clientHeight + 2) text.after(el("button", { type: "button", className: "plain", textContent: "全文を表示", onclick: (e) => { text.classList.remove("clip"); e.target.remove(); } }));
  });
  if (b.quoted) node.append(el("blockquote", {}, link(b.quoted.url, `引用: ${b.quoted.author_name || b.quoted.author_handle || "投稿"}`), "\n", b.quoted.text || ""));
  if (b.media.length) node.append(el("div", { className: `media n${Math.min(b.media.length, 4)}` }, ...b.media.slice(0, 4).map((m) => {
    const a = link(b.url, el("img", { src: m.thumb, alt: m.alt || "投稿の画像", loading: "lazy" }));
    if (m.type === "video") a.className = "video";
    return a;
  })));
  for (const l of b.links) node.append(el("p", { className: "link" }, link(l.url, l.title || l.url.replace(/^https?:\/\/(www\.)?/, ""))));
  if (b.note) node.append(el("p", { className: "note", textContent: b.note }));
  node.append(el("div", { className: "foot" }, ...b.tags.map((t) => el("button", { type: "button", className: "plain", textContent: `#${t}`, onclick: () => toggle(`tag:${t}`) })),
    link(b.url, `${b.created_at ? new Date(b.created_at).toLocaleDateString("ja-JP") : ""} Xで開く`)));
  return node;
}
function more() {
  $("results").append(...found.slice(shown, shown + PAGE).map(card));
  shown = Math.min(found.length, shown + PAGE);
  $("more").hidden = shown >= found.length;
}
function search() {
  const { test, warnings } = buildFilter($("q").value);
  found = posts.filter(test).sort(SORTS[$("sort").value]);
  shown = 0;
  $("results").replaceChildren(...warnings.map((w) => el("p", { className: "none", textContent: w })));
  if (!found.length) $("results").append(el("p", { className: "none", textContent: "見つかりませんでした。言葉を短くするか、絞り込みを外してみてください。" }));
  $("count").textContent = `${found.length.toLocaleString()}件`;
  document.querySelectorAll("[data-token]").forEach((b) => b.setAttribute("aria-pressed", String(hasToken(b.dataset.token))));
  more();
}
let typing;
$("q").oninput = (e) => { clearTimeout(typing); if (!e.isComposing) typing = setTimeout(search, 150); };
$("q").addEventListener("compositionend", () => { clearTimeout(typing); typing = setTimeout(search, 150); });
$("q").onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) $("q").blur(); };
$("sort").onchange = search;
$("more").onclick = more;
// 開き直したとき、上の方を見ていれば新しい内容にする
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && $("lock").hidden && Date.now() - loadedAt > 5 * 60000 && scrollY < 200) load().catch(fail);
});
load().catch(fail);
