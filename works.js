// YouTube いいね引き出し - 作品の引き出し（投稿から作品のリンクをたどって、販売ページのタイトルを集める）
// background.js から importScripts で読み込まれる（handlers / serial / getAll を共有）
'use strict';

const sleepW = (ms) => new Promise((r) => setTimeout(r, ms));
let job = { running: false, stop: false };
const scanWaiters = new Map();
let scanWin = null; // コメントを読むための小さいウィンドウ {windowId, tabId}

// Service Worker が途中で止まった時のために、起動時は「実行中」を解除しておく
chrome.storage.local.get({ workJob: null }).then(({ workJob }) => {
  if (workJob && workJob.running) chrome.storage.local.set({ workJob: { ...workJob, running: false } });
});

// ---------- 文字列まわり ----------
function decodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') {
      const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      try { return String.fromCodePoint(n); } catch (er) { return m; }
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[k] || m;
  });
}

function metaContent(html, prop) {
  const re = new RegExp(`<meta[^>]+(?:property|name)\\s*=\\s*["']${prop}["'][^>]*>`, 'i');
  const tag = (html.match(re) || [])[0];
  if (!tag) return '';
  const c = tag.match(/content\s*=\s*"([^"]*)"/i) || tag.match(/content\s*=\s*'([^']*)'/i);
  return c ? decodeEntities(c[1]).replace(/\s+/g, ' ').trim() : '';
}

// 販売ページに埋め込まれた商品データ（JSON-LD）から商品名を取る。ショップ名などが付かないので一番きれい
function productName(html) {
  const re = /<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch (e) { continue; }
    const list = [];
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { o.forEach(walk); return; }
      list.push(o);
      if (o['@graph']) walk(o['@graph']);
    })(data);
    for (const o of list) {
      const t = [].concat(o['@type'] || []).join(',');
      if (/Product|Book|CreativeWork|ComicIssue|Movie|VideoGame/i.test(t) && typeof o.name === 'string' && o.name.trim()) {
        return decodeEntities(o.name).replace(/\s+/g, ' ').trim();
      }
    }
  }
  return '';
}

// 画面をJavaScriptで組み立てるタイプのページ（FANZAブックスなど）は、埋め込みデータの中から
// 「URLの商品IDと同じIDを持つもの」の title / name を探す
function titleFromEmbeddedJSON(html, url) {
  const ids = (String(url).match(/[a-z0-9_]{6,}/gi) || []).filter((x) => /\d/.test(x) && /[a-z]/i.test(x) && !/^utm/i.test(x));
  const nums = (String(url).match(/\/(\d{5,})\//g) || []).map((x) => x.replace(/\//g, ''));
  const want = new Set([...ids.map((x) => x.toLowerCase()), ...nums]);
  if (!want.size) return '';
  const re = /<script[^>]*type\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try { data = JSON.parse(m[1]); } catch (e) { continue; }
    let found = '', count = 0;
    (function walk(o) {
      if (found || !o || typeof o !== 'object' || ++count > 300000) return;
      if (!Array.isArray(o)) {
        const t = typeof o.title === 'string' ? o.title : (typeof o.name === 'string' ? o.name : '');
        if (t && t.trim().length >= 2) {
          for (const k in o) {
            const v = o[k];
            if ((typeof v === 'string' || typeof v === 'number') && want.has(String(v).toLowerCase())) { found = t.trim(); return; }
          }
        }
      }
      for (const k in o) walk(o[k]);
    })(data);
    if (found) return found;
  }
  return '';
}

function firstLine(s) {
  return String(s || '').split(/\r?\n/).map((x) => x.trim()).find((x) => x && !/^https?:\/\//.test(x)) || '';
}

// 見出しの末尾についている「⬇️」「👇」などを外す
function cleanCaption(s) {
  return String(s || '').replace(/[\s⬇️👇️↓⤵️]+$/u, '').replace(/[⬇👇↓⤵]️?/gu, '').trim();
}

const SITE_RE = /(FANZA|ＦＡＮＺＡ|DMM|DLsite|BOOTH|メロンブックス|とらのあな|pixiv|Fantia|Ci-en|Amazon|楽天|BOOK☆WALKER|BookWalker|コミックシーモア|ebookjapan|DiGiket|ブックライブ|まんが王国|Renta|めちゃコミ|通販)/i;

function cleanTitle(raw, host) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  // 「作品名 - サークル - FANZA同人」「作品名 [サークル] | DLsite 同人 - R18」などから、ショップ名より前だけ残す
  const re = /\s*(?:\||｜| - | – | — )\s*/g;
  let m;
  while ((m = re.exec(t))) {
    const head = t.slice(0, m.index).trim();
    if (head.length >= 2 && SITE_RE.test(t.slice(m.index + m[0].length))) { t = head; break; }
  }
  t = t.replace(/^【[^】]*(FANZA|DLsite|R-?18|無料|セール|割引|OFF)[^】]*】\s*/i, '');
  if (/dlsite/i.test(host)) t = t.replace(/\s*\[[^\]]+\]\s*$/, '');
  return t || String(raw || '').trim();
}

function workKey(url) {
  const s = String(url || '');
  const cid = s.match(/cid=([a-z0-9_]+)/i);
  if (cid && /dmm|fanza/i.test(s)) return 'fanza:' + cid[1].toLowerCase();
  const dl = s.match(/product_id\/([A-Z]{2}\d{5,})/i) || s.match(/\b([RBV]J\d{6,})\b/i);
  if (dl && /dlsite/i.test(s)) return 'dlsite:' + dl[1].toUpperCase();
  try {
    const u = new URL(s);
    return u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, '');
  } catch (e) { return s; }
}

function shopName(host) {
  if (/dmm|fanza/i.test(host)) return 'FANZA';
  if (/dlsite/i.test(host)) return 'DLsite';
  if (/booth\.pm/i.test(host)) return 'BOOTH';
  if (/melonbooks/i.test(host)) return 'メロンブックス';
  if (/toranoana/i.test(host)) return 'とらのあな';
  if (/fantia/i.test(host)) return 'Fantia';
  if (/ci-en/i.test(host)) return 'Ci-en';
  return String(host || '').replace(/^www\./, '');
}

// ---------- 通信 ----------
async function getJSON(url) {
  try {
    const r = await fetch(url, { credentials: 'omit' });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}

async function fetchPage(url) {
  const res = await fetch(url, { redirect: 'follow', credentials: 'include' });
  const finalUrl = res.url || url;
  const ct = res.headers.get('content-type') || '';
  const html = !ct || /html|text/i.test(ct) ? (await res.text()).slice(0, 800000) : '';
  const rf = html.match(/<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["'][^"']*?url\s*=\s*([^"'>\s]+)/i);
  return { finalUrl, status: res.status, html, refresh: rf ? decodeEntities(rf[1]) : null };
}

// HTMLの中の JSON（var ytInitialData = {...}）を取り出す
function extractJSON(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) return null;
  const j = src.indexOf('{', i);
  let depth = 0, inStr = false, esc = false;
  for (let k = j; k < src.length; k++) {
    const c = src[k];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(src.slice(j, k + 1)); } catch (e) { return null; }
      }
    }
  }
  return null;
}

function unwrapYouTubeRedirect(url) {
  try {
    const u = new URL(url, 'https://www.youtube.com');
    if (/youtube\.com$/.test(u.hostname) && u.pathname === '/redirect') return u.searchParams.get('q') || '';
    return u.href;
  } catch (e) { return ''; }
}

const isYouTube = (url) => { try { return /(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(url).hostname); } catch (e) { return true; } };

// ---------- YouTube の投稿ページを読む（本文・リンク・画像） ----------
async function fetchPostInfo(pid) {
  const res = await fetch(`https://www.youtube.com/post/${pid}`, { credentials: 'include' });
  const html = await res.text();
  const d = extractJSON(html, 'var ytInitialData');
  let p = null;
  (function walk(o, depth) {
    if (p || !o || typeof o !== 'object' || depth > 40) return;
    if (o.backstagePostRenderer) { p = o.backstagePostRenderer; return; }
    for (const k in o) walk(o[k], depth + 1);
  })(d, 0);
  if (!p) return { caption: '', links: [], thumb: '', images: [], rawText: '', found: false };
  const runs = (p.contentText && p.contentText.runs) || [];
  let caption = '';
  const links = [];
  for (const r of runs) {
    const u = r.navigationEndpoint && r.navigationEndpoint.urlEndpoint && r.navigationEndpoint.urlEndpoint.url;
    if (u) {
      const real = unwrapYouTubeRedirect(u);
      if (real && !isYouTube(real) && !links.includes(real)) links.push(real);
      continue;
    }
    if (!links.length) caption += r.text || '';
  }
  const text = runs.map((r) => r.text || '').join('');
  // リンクを本物のURLに置き換えた本文（リンクの周りの言葉でセール用かどうかを見るため）
  const linkText = runs.map((r) => {
    const u = r.navigationEndpoint && r.navigationEndpoint.urlEndpoint && r.navigationEndpoint.urlEndpoint.url;
    return u ? unwrapYouTubeRedirect(u) : (r.text || '');
  }).join('');
  for (const m of text.matchAll(/https?:\/\/[^\s　"'<>]+/g)) {
    const s = m[0];
    if (/(\.\.\.|…)$/.test(s) || isYouTube(s) || links.includes(s)) continue;
    links.push(s);
  }
  // 投稿の画像（複数枚にも対応。一番大きいサイズを使う）
  const att = p.backstageAttachment || {};
  const renderers = att.backstageImageRenderer ? [att.backstageImageRenderer]
    : ((att.postMultiImageRenderer && att.postMultiImageRenderer.images) || []).map((x) => x.backstageImageRenderer).filter(Boolean);
  const images = [];
  for (const r of renderers) {
    const th = r.image && r.image.thumbnails;
    if (th && th.length) {
      let u = th[th.length - 1].url || '';
      if (u.startsWith('//')) u = 'https:' + u;
      if (u && !images.includes(u)) images.push(u);
    }
  }
  return { caption: cleanCaption(firstLine(caption) || firstLine(text)), links, thumb: images[0] || '', images, rawText: text, linkText, found: true };
}

// ---------- コメント欄を読む（投稿ページを小さいウィンドウで開いて、content.js に読んでもらう） ----------
async function scanComments(pid) {
  const url = `https://www.youtube.com/post/${pid}#ytdrawer-scan`;
  try {
    if (scanWin) {
      await chrome.tabs.update(scanWin.tabId, { url });
    } else {
      const w = await chrome.windows.create({ url, type: 'popup', width: 520, height: 820, focused: false });
      scanWin = { windowId: w.id, tabId: w.tabs[0].id };
    }
  } catch (e) {
    scanWin = null;
    return [];
  }
  const key = 'post:' + pid;
  return new Promise((res) => {
    const t = setTimeout(() => { scanWaiters.delete(key); res([]); }, 45000);
    scanWaiters.set(key, (links) => { clearTimeout(t); scanWaiters.delete(key); res(links || []); });
  });
}

chrome.windows.onRemoved.addListener((id) => {
  if (scanWin && scanWin.windowId === id) {
    scanWin = null;
    if (job.running) job.stop = true; // ウィンドウを閉じたら中断
    for (const fn of [...scanWaiters.values()]) fn([]);
  }
});

// ---------- 「作品のリンク」と「セールのお知らせリンク」を見分ける ----------
const SALE_WORDS = /セール|SALE|割引|OFF|オフ|クーポン|キャンペーン|開催中|ポイント|還元|半額|お得|決済|PayPay|メルペイ|特価|値下げ|期間限定|大放出|まとめ買い|ランキング|人気作|新作一覧|無料で読|🉐/i;
const WORK_WORDS = /紹介作品|作品は|作品名|作品はこちら|本編|続き|つづき|はこちら|ｺﾁﾗ|コチラ|詳細|全編|フル|元ネタ|タイトル/;
const PRODUCT_URL = /cid=|\/product\/|product_id|\/works?\/[\w=-]*\d|\/items?\/\d|\/detail\/|\/dp\//i;
const SALE_PAGE = /campaign|\/sale|feature|special|\/list\/|search|ranking|\/event|\/genre/i;

// 文章の中で各リンクの周り（同じ行と1つ前の行、空行で区切られたまとまり）を見て、セール用のリンクを後回しにする
function orderLinks(text, urls) {
  if (urls.length < 2) return { work: urls.slice(), sale: [] };
  const t = String(text || '');
  const lines = t.split(/\r?\n/);
  const blocks = t.split(/\r?\n\s*\r?\n/);
  const blockOf = (u) => blocks.findIndex((b) => b.includes(u));
  const distinct = new Set(urls.map(blockOf)).size > 1;
  const work = [], sale = [];
  for (const u of urls) {
    const li = lines.findIndex((l) => l.includes(u));
    const lineCtx = li < 0 ? '' : ((lines[li - 1] || '') + '\n' + lines[li]).split(u).join(' ');
    const bi = blockOf(u);
    const blockCtx = distinct && bi >= 0 ? blocks[bi].split(u).join(' ') : '';
    const isSale = (SALE_WORDS.test(lineCtx) || SALE_WORDS.test(blockCtx)) && !WORK_WORDS.test(lineCtx);
    (isSale ? sale : work).push(u);
  }
  return { work, sale };
}

// リンクを順番にたどる。作品っぽいリンクが1つでもあれば、セール用のリンクには行かない
async function tryLinks(text, urls, depth, ctx) {
  const { work, sale } = orderLinks(text, urls);
  const list = work.length ? work : sale;
  let lastErr = null;
  for (const x of list.slice(0, 3)) {
    const r = await followLink(x, depth, ctx);
    if (r && (r.title || r.agecheck)) return r;
    if (r && r.error) lastErr = r;
  }
  if (work.length && sale.length) ctx.trail.push({ url: sale.join(' , '), skipped: 'セールのお知らせと判断して見ていません' });
  return lastErr;
}

function redirectParam(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch (e) { return null; }
  if (/\/age_check\//.test(u.pathname)) return null;
  for (const k of ['lurl', 'url', 'to', 'u', 'dest', 'redirect']) {
    const t = u.searchParams.get(k);
    if (t && /^https?:\/\//i.test(t)) {
      try { if (new URL(t).hostname !== u.hostname) return { k, t }; } catch (e) {}
    }
  }
  return null;
}

// ---------- リンクをたどって販売ページを探す ----------
async function followLink(url, depth, ctx) {
  if (depth > 5) return null;
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  const h = u.hostname.replace(/^(www|mobile|m)\./, '');

  // X（旧Twitter）：本文の中のリンクを順番にたどる
  if (/^(x|twitter|fxtwitter|vxtwitter|fixupx)\.com$/.test(h)) {
    const m = u.pathname.match(/^\/([^/]+)\/status(?:es)?\/(\d+)/);
    if (!m) return null;
    const tw = await getJSON(`https://api.fxtwitter.com/${m[1]}/status/${m[2]}`);
    const t = tw && tw.tweet;
    if (!t) return { error: 'Xの投稿が読めませんでした（削除・非公開かも）' };
    if (!ctx.hint) ctx.hint = firstLine(t.text);
    const urls = [];
    const facets = (t.raw_text && t.raw_text.facets) || [];
    for (const f of facets) if (f.type === 'url') urls.push(f.replacement || f.original);
    if (!urls.length) for (const mm of String(t.text || '').matchAll(/https?:\/\/[^\s　]+/g)) urls.push(mm[0]);
    if (!urls.length && t.quote && t.quote.url) urls.push(t.quote.url);
    const r = await tryLinks(t.text, urls, depth + 1, ctx);
    if (r && (r.title || r.agecheck)) return r;
    return { error: (r && r.error) || 'Xの投稿から販売ページが見つかりませんでした' };
  }

  // Bluesky：本文のリンクとリンクカードをたどる
  if (h === 'bsky.app') {
    const m = u.pathname.match(/^\/profile\/([^/]+)\/post\/([\w]+)/);
    if (!m) return null;
    let did = decodeURIComponent(m[1]);
    if (!did.startsWith('did:')) {
      const r = await getJSON(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(did)}`);
      did = r && r.did;
      if (!did) return { error: 'Blueskyのアカウントが読めませんでした' };
    }
    const th = await getJSON(`https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?depth=0&parentHeight=0&uri=${encodeURIComponent(`at://${did}/app.bsky.feed.post/${m[2]}`)}`);
    const post = th && th.thread && th.thread.post;
    if (!post) return { error: 'Blueskyの投稿が読めませんでした' };
    if (!ctx.hint) ctx.hint = firstLine(post.record && post.record.text);
    const urls = [];
    let text = String((post.record && post.record.text) || '');
    const bytes = new TextEncoder().encode(text);
    const swaps = [];
    for (const f of (post.record && post.record.facets) || []) {
      for (const ft of f.features || []) {
        if (!ft.uri) continue;
        urls.push(ft.uri);
        if (f.index) swaps.push([new TextDecoder().decode(bytes.slice(f.index.byteStart, f.index.byteEnd)), ft.uri]);
      }
    }
    for (const [disp, uri] of swaps) if (disp) text = text.replace(disp, uri); // 本文の省略表示を本物のURLに置き換え
    const ext = post.embed && (post.embed.external || (post.embed.media && post.embed.media.external));
    if (ext && ext.uri && !urls.includes(ext.uri)) urls.push(ext.uri);
    const r = await tryLinks(text, urls, depth + 1, ctx);
    if (r && (r.title || r.agecheck)) return r;
    return { error: (r && r.error) || 'Blueskyの投稿から販売ページが見つかりませんでした' };
  }

  if (isYouTube(url)) return null;

  // それ以外（短縮URL・アフィリエイトリンク・販売ページ）
  // アフィリエイトの中継URLで、行き先がパラメータに入っているものはそのまま行き先へ
  const rp = redirectParam(url);
  if (rp) {
    ctx.trail.push({ url, via: rp.k });
    return followLink(rp.t, depth + 1, ctx);
  }
  let p;
  try { p = await fetchPage(url); } catch (e) {
    ctx.trail.push({ url, err: String(e && e.message || e) });
    return { error: 'ページを開けませんでした' };
  }
  const fu = p.finalUrl;
  const hop = { url, final: fu, status: p.status, len: p.html.length, title: (metaContent(p.html, 'og:title') || ((p.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '')).replace(/\s+/g, ' ').trim().slice(0, 120) };
  ctx.trail.push(hop);
  const rp2 = fu !== url && redirectParam(fu);
  if (rp2) return followLink(rp2.t, depth + 1, ctx);
  const fh = (() => { try { return new URL(fu).hostname; } catch (e) { return ''; } })();

  if (/\/age_check\//.test(fu) || (/dmm\.co\.jp|fanza/i.test(fh) && /年齢認証/.test(p.html.slice(0, 20000)) && !metaContent(p.html, 'og:title'))) {
    let r = '';
    try { r = new URL(fu).searchParams.get('rurl') || ''; } catch (e) {}
    return { agecheck: true, url: r || fu };
  }
  if (fu !== url && /^(https?:\/\/)?(www\.)?(x|twitter)\.com\/|bsky\.app\//.test(fu.replace(/^https?:\/\//, ''))) {
    return followLink(fu, depth + 1, ctx);
  }

  let title = metaContent(p.html, 'og:title') || decodeEntities((p.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim();
  if (!title || p.html.length < 6000) {
    const js = p.html.match(/location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:replace|assign)\(\s*["']([^"']+)["']/);
    const next = p.refresh || (js && (js[1] || js[2]));
    if (next) {
      let abs = '';
      try { abs = new URL(decodeEntities(next), fu).href; } catch (e) {}
      if (abs && abs !== url && abs !== fu) return followLink(abs, depth + 1, ctx);
    }
  }
  const pn = productName(p.html) || titleFromEmbeddedJSON(p.html, fu);
  hop.pick = pn ? 'data' : 'title';
  if (pn && !title) title = pn;
  if (!title) return { error: '販売ページのタイトルが見つかりませんでした' };
  // 作品ページではなく、セール・キャンペーンの一覧ページに着いた場合は使わない
  let fpath = '';
  try { fpath = new URL(fu).pathname + new URL(fu).search; } catch (e) {}
  if (!PRODUCT_URL.test(fu) && (SALE_PAGE.test(fpath) || SALE_WORDS.test(title))) {
    hop.pick = 'sale';
    return { error: 'セール・キャンペーンのページでした（' + title.slice(0, 40) + '）' };
  }
  // サイト名だけのタイトル（作品名が入っていない）は失敗扱い
  if (!pn && SITE_RE.test(title) && cleanTitle(title, fh) === title.trim() && title.length < 30) {
    return { error: '販売ページの作品名が読めませんでした（' + title + '）' };
  }
  return {
    title: pn || cleanTitle(title, fh), rawTitle: title, url: fu, host: fh,
    shop: shopName(fh), thumb: metaContent(p.html, 'og:image'), key: workKey(fu)
  };
}

// ---------- 1つの投稿を処理する ----------
// 「続きはコメント欄へ」などの言葉があれば、画像だけでもコメント欄を調べる
const COMMENT_HINT = /コメント|コメ欄|ｺﾒﾝﾄ|リプ|続き|つづき|固定|概要欄|下記|下から|作品は|作品名|リンク|👇|⬇|↓|⤵/;

async function resolvePost(postId, { allowScan, forceScan }) {
  const { videos } = await chrome.storage.local.get({ videos: {} });
  const v = videos[postId];
  if (!v || v.type !== 'post') return;
  const pid = postId.replace(/^post:/, '');

  let info = { caption: '', links: [], thumb: '', images: [], rawText: '', found: false };
  try { info = await fetchPostInfo(pid); } catch (e) {}
  let links = info.links;
  // 画像だけの投稿は、コメント欄を調べずに「画像」として登録（速さ優先）
  if (!links.length && info.images.length && !forceScan && !COMMENT_HINT.test(info.rawText)) {
    await saveImage(postId, info);
    return 'image';
  }
  let where = 'post';
  if (!links.length && allowScan) {
    links = await scanComments(pid);
    where = 'comment';
  }

  const ctx = { hint: '', trail: [] };
  let r = null;
  let err = '';
  try {
    const x = await tryLinks(where === 'post' ? info.linkText : '', links, 0, ctx);
    if (x && (x.title || x.agecheck)) r = x;
    else if (x && x.error) err = x.error;
  } catch (e) { err = String(e && e.message || e); }

  const caption = info.caption || cleanCaption(firstLine(v.text)) || v.title;
  const hint = ctx.hint && !/紹介作品|こちら|コチラ|詳細|👇|⬇|↓|^【/.test(ctx.hint) ? ctx.hint : '';
  let work = null;
  let status;
  if (r && r.title) {
    status = 'ok';
    work = { ...r, provisional: false, note: '' };
  } else if (r && r.agecheck) {
    status = 'agecheck';
    work = { title: hint || caption, url: r.url, key: workKey(r.url), host: 'www.dmm.co.jp', shop: 'FANZA', provisional: true, note: 'FANZAの年齢確認が必要です' };
  } else if (links.length) {
    status = 'notitle';
    work = { title: hint || caption, url: links[0], key: 'post:' + pid, host: '', shop: '', provisional: true, note: err || '販売ページのタイトルが取れませんでした' };
  } else {
    status = info.found ? (allowScan ? 'nolink' : 'needscan') : 'error';
  }
  const trail = [{ post: `https://www.youtube.com/post/${pid}`, links: links.slice(0, 3), where }].concat(ctx.trail).slice(0, 12);
  await saveWork(postId, status, work, info.thumb, where, status === 'error' ? '投稿ページが読めませんでした' : err, trail, info.found ? info.images : null);
  // コメント欄まで調べても作品がなく、画像がある投稿は「画像」として登録
  if (status === 'nolink' && info.images.length) { await saveImage(postId, info); return 'image'; }
  return status;
}

function saveWork(postId, status, work, postThumb, where, msg, trail, images) {
  return serial(async () => {
    const { videos, works } = await chrome.storage.local.get({ videos: {}, works: {} });
    const v = videos[postId];
    if (!v) return;
    const now = Date.now();
    const prevKey = v.work && v.work.key;
    let carryMemo = '';
    if (prevKey && works[prevKey] && (!work || prevKey !== work.key)) {
      const pw = works[prevKey];
      pw.posts = (pw.posts || []).filter((x) => x !== postId);
      // 「画像」として登録していた枠は、作品が見つかったら消す（メモは作品へ引き継ぐ）
      // 紹介している投稿がなくなった枠は消す（自分でチェック・メモ・名前直しをしたものは残す）
      if (!pw.posts.length && (pw.provisional || (!pw.checked && !pw.memo && !pw.manual))) {
        if (pw.kind === 'image' && pw.memo) carryMemo = pw.memo;
        delete works[prevKey];
      }
    }
    if (work) {
      const ex = works[work.key];
      if (ex) {
        if (!ex.posts.includes(postId)) ex.posts.push(postId);
        if (ex.provisional && !work.provisional) {
          Object.assign(ex, { title: work.title, rawTitle: work.rawTitle || '', url: work.url, host: work.host, shop: work.shop, provisional: false, note: '' });
          if (work.thumb) ex.thumb = work.thumb;
        }
      } else {
        works[work.key] = {
          key: work.key, title: work.title || '(タイトル不明)', rawTitle: work.rawTitle || '',
          url: work.url, host: work.host || '', shop: work.shop || '',
          thumb: work.thumb || postThumb || v.thumb || '',
          provisional: !!work.provisional, note: work.note || '',
          posts: [postId], addedAt: v.likedAt || now, checked: false, memo: ''
        };
      }
      const nw = works[work.key];
      if (carryMemo && !nw.memo) nw.memo = carryMemo;
    }
    v.work = { status, key: work ? work.key : '', where: work ? where : '', msg: msg || '', at: now, v: 2, trail: status === 'ok' ? undefined : trail };
    if (Array.isArray(images)) v.images = images;
    await chrome.storage.local.set({ videos, works });
  });
}

function saveImage(postId, info) {
  return serial(async () => {
    const { videos, works } = await chrome.storage.local.get({ videos: {}, works: {} });
    const v = videos[postId];
    if (!v) return;
    const pid = postId.replace(/^post:/, '');
    const key = 'img:' + pid;
    const prevKey = v.work && v.work.key;
    if (prevKey && prevKey !== key && works[prevKey]) {
      const pw = works[prevKey];
      pw.posts = (pw.posts || []).filter((x) => x !== postId);
      if (!pw.posts.length && pw.provisional) delete works[prevKey];
    }
    const ex = works[key];
    if (ex) {
      ex.images = info.images;
      ex.thumb = info.images[0] || ex.thumb;
    } else {
      works[key] = {
        key, kind: 'image', title: info.caption || '(画像のみの投稿)', rawTitle: '',
        url: v.url || `https://www.youtube.com/post/${pid}`, host: '', shop: '画像',
        thumb: info.images[0] || '', images: info.images,
        provisional: true, note: '', posts: [postId], addedAt: v.likedAt || Date.now(), checked: false, memo: ''
      };
    }
    v.images = info.images;
    v.work = { status: 'image', key, where: '', msg: '', at: Date.now() };
    await chrome.storage.local.set({ videos, works });
  });
}

// すでに処理済みの投稿の画像だけを取り直す（作品リンクはたどらないので速い）
async function refreshImages(postId) {
  const pid = postId.replace(/^post:/, '');
  let info;
  try { info = await fetchPostInfo(pid); } catch (e) { return; }
  if (!info.found) return;
  const { videos } = await chrome.storage.local.get({ videos: {} });
  const v = videos[postId];
  if (v && v.work && v.work.status === 'nolink' && info.images.length && !info.links.length) {
    await saveImage(postId, info);
    return;
  }
  await serial(async () => {
    const d = await chrome.storage.local.get({ videos: {}, works: {} });
    const x = d.videos[postId];
    if (!x) return;
    x.images = info.images;
    const w = x.work && x.work.key && d.works[x.work.key];
    if (w && !w.thumb && info.images[0]) w.thumb = info.images[0];
    await chrome.storage.local.set({ videos: d.videos, works: d.works });
  });
}

// ---------- まとめて処理 ----------
async function setJob(patch) {
  const { workJob } = await chrome.storage.local.get({ workJob: {} });
  await chrome.storage.local.set({ workJob: { ...(workJob || {}), ...patch } });
}

async function runWorkJob({ mode, ids }) {
  if (job.running) return;
  job = { running: true, stop: false };
  let done = 0, ok = 0;
  try {
    const { videos } = await chrome.storage.local.get({ videos: {} });
    let targets;
    let light = [];
    if (ids && ids.length) targets = ids.filter((id) => videos[id] && videos[id].type === 'post');
    else {
      const posts = Object.values(videos).filter((v) => v.type === 'post').sort((a, b) => b.likedAt - a.likedAt);
      targets = posts
        .filter((v) => mode === 'retry'
          ? v.work && !['ok', 'removed', 'image'].includes(v.work.status)
          : !v.work || v.work.status === 'needscan')
        .map((v) => v.id);
      if (mode !== 'retry') light = posts.filter((v) => v.work && v.work.status !== 'needscan' && !Array.isArray(v.images)).map((v) => v.id);
      // 前のバージョンでセールのページを拾ってしまったかもしれない作品は調べ直す
      if (mode === 'new') {
        const { works } = await chrome.storage.local.get({ works: {} });
        for (const v of posts) {
          const w = v.work && v.work.status === 'ok' && works[v.work.key];
          if (w && !w.manual && (v.work.v || 1) < 2 && (!PRODUCT_URL.test(w.url || '') || SALE_WORDS.test(w.rawTitle || w.title || '')) && !targets.includes(v.id)) targets.push(v.id);
        }
      }
    }
    await setJob({ running: true, done: 0, ok: 0, total: targets.length + light.length, current: '', startedAt: Date.now(), mode });
    for (const id of light) {
      if (job.stop) break;
      await setJob({ current: '画像を読み込み中' });
      try { await refreshImages(id); } catch (e) {}
      done++;
      await setJob({ done });
      await sleepW(300);
    }
    for (const id of targets) {
      if (job.stop) break;
      const v = (await chrome.storage.local.get({ videos: {} })).videos[id];
      await setJob({ current: v ? v.title : '' });
      let st = 'error';
      try { st = await resolvePost(id, { allowScan: true, forceScan: mode === 'scan' }); }
      catch (e) { await saveWork(id, 'error', null, '', '', String(e && e.message || e)); }
      done++;
      if (st === 'ok' || st === 'image') ok++;
      await setJob({ done, ok });
      await sleepW(500);
    }
  } finally {
    job.running = false;
    if (scanWin) {
      try { await chrome.windows.remove(scanWin.windowId); } catch (e) {}
      scanWin = null;
    }
    await setJob({ running: false, current: '', finishedAt: Date.now(), stopped: job.stop });
  }
}

Object.assign(handlers, {
  async startWorkJob({ mode, ids }) {
    if (job.running) return { ok: false, error: 'すでに実行中です' };
    runWorkJob({ mode, ids }); // 待たない（長くかかるため）
    return { ok: true };
  },
  async stopWorkJob() {
    job.stop = true;
    return { ok: true };
  },
  async scanResult({ postId, links }) {
    const fn = scanWaiters.get(postId);
    if (fn) fn(links);
    return { ok: true };
  },
  async workUpdate({ keys, set }) {
    const { works } = await chrome.storage.local.get({ works: {} });
    const allowed = {};
    if (set && 'checked' in set) allowed.checked = !!set.checked;
    if (set && 'memo' in set) allowed.memo = String(set.memo || '').slice(0, 1000);
    if (set && 'title' in set && String(set.title).trim()) { allowed.title = String(set.title).trim().slice(0, 200); allowed.manual = true; }
    for (const k of keys || []) if (works[k]) Object.assign(works[k], allowed);
    await chrome.storage.local.set({ works });
    return { ok: true };
  },
  async workRemove({ keys }) {
    const { works, videos } = await chrome.storage.local.get({ works: {}, videos: {} });
    for (const k of keys || []) {
      const w = works[k];
      if (!w) continue;
      for (const pid of w.posts || []) if (videos[pid] && videos[pid].work) videos[pid].work.status = 'removed';
      delete works[k];
    }
    await chrome.storage.local.set({ works, videos });
    return { ok: true };
  }
});

// いいねした投稿は、本文にリンクがあればその場で作品名を取りにいく（コメント欄はまとめて処理する時だけ）
function autoResolve(postId) {
  setTimeout(() => {
    if (!job.running) resolvePost(postId, { allowScan: false }).catch(() => {});
  }, 1500);
}
