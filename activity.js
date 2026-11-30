// YouTube いいね引き出し - Googleマイアクティビティ（YouTubeの履歴）から投稿を取り込む
(() => {
  'use strict';
  if (window.__ytIineActivity) return;
  window.__ytIineActivity = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const txt = (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const alive = () => {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  };
  const send = (msg) => new Promise((res) => {
    if (!alive()) return res(null);
    try {
      chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r || null); });
    } catch (e) { res(null); }
  });

  // 投稿のIDを取り出す（/post/ID 形式と、古い ?lb=ID 形式の両方。Googleのリダイレクトリンクも中を見る）
  function postIdOf(href, depth = 0) {
    try {
      const u = new URL(href, location.href);
      if (!/(^|\.)youtube\.com$/.test(u.hostname)) {
        const q = u.searchParams.get('q') || u.searchParams.get('url');
        return q && depth < 2 ? postIdOf(q, depth + 1) : null;
      }
      const m = u.pathname.match(/^\/post\/([\w-]{10,})/);
      if (m) return m[1];
      const lb = u.searchParams.get('lb');
      return lb && /^[\w-]{10,}$/.test(lb) ? lb : null;
    } catch (e) { return null; }
  }
  const isChannelLink = (href) => /youtube\.com\/(channel\/|@|c\/|user\/)/.test(href || '') && !postIdOf(href);

  // ---------- 日付の読み取り（できなければ null） ----------
  function parseDay(s) {
    const now = new Date();
    const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    s = (s || '').trim();
    if (/^(今日|Today)/i.test(s)) return d0;
    if (/^(昨日|Yesterday)/i.test(s)) return new Date(d0.getTime() - 864e5);
    let m = s.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    m = s.match(/^(\d{1,2})月\s*(\d{1,2})日/);
    if (m) {
      const d = new Date(now.getFullYear(), +m[1] - 1, +m[2]);
      if (d > now) d.setFullYear(d.getFullYear() - 1);
      return d;
    }
    m = s.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    return null;
  }

  function dateOf(card) {
    // カードの手前にある一番近い日付見出しを探す
    let day = null;
    let el = card;
    for (let i = 0; i < 12 && el && !day; i++, el = el.parentElement) {
      const heads = el.querySelectorAll('h2, h3, [role="heading"]');
      for (let j = heads.length - 1; j >= 0; j--) {
        const h = heads[j];
        if (card.contains(h)) continue;
        if (!(h.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        const d = parseDay(txt(h));
        if (d) { day = d; break; }
      }
    }
    if (!day) return null;
    const tm = txt(card).match(/(?:^|\D)(\d{1,2}):(\d{2})(?!\d)/);
    if (tm) day.setHours(+tm[1], +tm[2]);
    else day.setHours(12, 0);
    return day.getTime();
  }

  // ---------- 1件分のカードを読む ----------
  // 動画・ショート・投稿を区別するキー（同じカードかどうかの判定用）
  function targetKey(href) {
    const pid = postIdOf(href);
    if (pid) return 'p:' + pid;
    try {
      const u = new URL(href, location.href);
      if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
      if (u.pathname === '/watch' && u.searchParams.get('v')) return 'v:' + u.searchParams.get('v');
      const m = u.pathname.match(/^\/shorts\/([\w-]+)/);
      return m ? 'v:' + m[1] : null;
    } catch (e) { return null; }
  }

  // 投稿リンクから上にたどって、その1件分のカードを見つける
  function cardOf(a, pid) {
    let card = a;
    const me = 'p:' + pid;
    for (let i = 0; i < 10 && card.parentElement && card.parentElement !== document.body; i++) {
      const parent = card.parentElement;
      let other = false;
      for (const x of parent.querySelectorAll('a[href]')) {
        const k = targetKey(x.href);
        if (k && k !== me) { other = true; break; }
      }
      if (other) break;
      if ([...parent.querySelectorAll('h1, h2, h3, [role="heading"]')].some((h) => !card.contains(h))) break;
      card = parent;
    }
    return card;
  }

  function readCard(card, pid) {
    const postLinks = [...card.querySelectorAll('a[href]')].filter((x) => postIdOf(x.href) === pid);
    let title = '';
    for (const x of postLinks) {
      const t = txt(x);
      if (t.length > title.length && !/^(詳細|Details|投稿|Post)$/i.test(t)) title = t;
    }
    title = title.replace(/^(高く評価しました|高く評価|Liked)\s*[:：]?\s*/i, '');
    const ch = [...card.querySelectorAll('a[href]')].find((x) => isChannelLink(x.href) && txt(x));
    let thumb = '';
    for (const img of card.querySelectorAll('img[src^="http"]')) {
      const r = img.getBoundingClientRect();
      if (r.width >= 60 || img.naturalWidth >= 120) { thumb = img.src; break; }
    }
    const item = {
      id: 'post:' + pid, type: 'post',
      title: title.slice(0, 120) || '(投稿)', text: title.slice(0, 2000),
      channel: txt(ch), channelUrl: ch ? ch.href : '',
      thumb, url: `https://www.youtube.com/post/${pid}`
    };
    const t = dateOf(card);
    if (t) item.likedAt = t;
    return item;
  }

  function collect(found) {
    for (const a of document.querySelectorAll('a[href]')) {
      const pid = postIdOf(a.href);
      if (!pid || found.has(pid)) continue;
      const card = cardOf(a, pid);
      const ct = txt(card);
      found.set(pid, { item: readCard(card, pid), liked: /高く評価|Liked|いいね/i.test(ct), disliked: /低く評価|Disliked/i.test(ct) });
    }
  }

  // ---------- 取り込みボタン ----------
  let btn = null, running = false, cancel = false;
  // YouTube関係のページ、またはYouTubeの投稿へのリンクがあるページでボタンを出す
  const onYouTubePage = () =>
    /youtube/i.test(location.href) ||
    [...document.querySelectorAll('a[href*="youtube.com"]')].some((a) => postIdOf(a.href));

  function ensureButton() {
    if (!onYouTubePage()) { if (btn) btn.remove(); btn = null; return; }
    if (btn && btn.isConnected) return;
    btn = document.createElement('button');
    Object.assign(btn.style, {
      position: 'fixed', right: '24px', bottom: '24px', zIndex: 2147483646,
      background: '#ff0033', color: '#fff', border: 'none', borderRadius: '24px',
      padding: '12px 20px', font: 'bold 14px "Roboto","Noto Sans JP",sans-serif',
      cursor: 'pointer', boxShadow: '0 4px 16px rgba(0,0,0,.4)', maxWidth: '60vw'
    });
    btn.textContent = '📥 いいねした投稿を引き出しに取り込む';
    btn.title = '「YouTube 投稿でのアクティビティ」のページで押してください';
    btn.addEventListener('click', () => {
      if (running) { cancel = true; btn.textContent = '中断しています…'; }
      else run();
    });
    document.body.appendChild(btn);
  }

  function clickLoadMore() {
    const b = [...document.querySelectorAll('button, [role="button"]')]
      .find((x) => /^(さらに表示|さらに読み込む|もっと見る|Load more|Show more)$/i.test(txt(x)) && x.offsetParent);
    if (b) b.click();
  }

  async function run() {
    running = true;
    cancel = false;
    const set = (t) => { if (btn) btn.textContent = t; };
    const found = new Map();
    const startY = scrollY;
    let last = -1, stable = 0, height = 0;
    while (!cancel && stable < 8) {
      collect(found);
      const h = document.documentElement.scrollHeight;
      if (found.size === last && h === height) stable++;
      else { stable = 0; last = found.size; height = h; }
      set(`読み込み中… 投稿 ${found.size}件（クリックで中断）`);
      clickLoadMore();
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(900);
    }
    collect(found);
    const all = [...found.values()];
    if (!all.length) {
      set('投稿が見つかりませんでした（「YouTube 投稿でのアクティビティ」のページで押してね）');
      running = false;
      return;
    }
    // 「高く評価」と書かれたものだけにする（見分けがつかない時は全部）
    const likedOnes = all.filter((x) => x.liked && !x.disliked);
    const pick = likedOnes.length ? likedOnes : all.filter((x) => !x.disliked);
    const items = pick.map((x) => x.item);
    set(`保存中… ${items.length}件`);
    const r = await send({ type: 'upsert', items, mode: 'import' });
    running = false;
    if (!r || !r.ok) { set('保存に失敗しました。ページを再読み込みしてもう一度試してね'); return; }
    set(`✅ 投稿 ${items.length}件を確認（新しく ${r.added}件 追加）`);
    window.scrollTo(0, startY);
  }

  // 「YouTube 投稿でのアクティビティ」のURL（アカウント番号付き）を覚えて、一覧画面のメニューから直接開けるようにする
  function rememberUrl() {
    if (!/[?&]page=youtube_posts_activity/.test(location.href) || !alive()) return;
    try {
      const u = new URL(location.href);
      ['utm_medium', 'utm_source'].forEach((k) => u.searchParams.delete(k));
      chrome.storage.local.set({ postsActivityUrl: u.toString() });
    } catch (e) {}
  }
  rememberUrl();
  setInterval(rememberUrl, 5000);

  setInterval(ensureButton, 1500);
  ensureButton();
})();
