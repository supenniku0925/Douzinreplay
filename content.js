// YouTube いいね引き出し - content script (youtube.com で動く)
(() => {
  'use strict';
  if (window.__ytIineDrawer) return;
  window.__ytIineDrawer = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const txt = (el) => ((el && el.textContent) || '').replace(/\s+/g, ' ').trim();
  const thumbOf = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
  const alive = () => {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  };
  const send = (msg) => new Promise((res) => {
    if (!alive()) return res(null);
    try {
      chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r || null); });
    } catch (e) { res(null); }
  });

  function fmtDur(sec) {
    if (!sec || !isFinite(sec)) return '';
    sec = Math.round(sec);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function vidFromHref(href) {
    try {
      const u = new URL(href, location.origin);
      if (u.pathname === '/watch') return u.searchParams.get('v');
      const m = u.pathname.match(/^\/shorts\/([\w-]{6,})/);
      return m ? m[1] : null;
    } catch (e) { return null; }
  }

  // ---------- 小さな通知 ----------
  let toastEl, toastTimer;
  function toast(msg) {
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement('div');
      Object.assign(toastEl.style, {
        position: 'fixed', left: '24px', bottom: '24px', zIndex: 2147483647,
        background: 'rgba(28,28,28,.95)', color: '#fff', padding: '10px 16px',
        borderRadius: '10px', font: '14px/1.4 "Roboto","Noto Sans JP",sans-serif',
        boxShadow: '0 4px 16px rgba(0,0,0,.4)', transition: 'opacity .3s', opacity: '0',
        pointerEvents: 'none'
      });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 2200);
  }

  // ---------- いいねボタンの監視 ----------
  const LIKE_HOST = 'like-button-view-model, ytd-toggle-button-renderer#like-button, #like-button, ytd-like-button-renderer';
  const EXCLUDE = 'ytd-comment-engagement-bar, ytd-comment-view-model, ytd-comment-renderer, ytd-comment-thread-renderer, dislike-button-view-model, #dislike-button';
  const POST_HOST = 'ytd-backstage-post-renderer, ytd-post-renderer';

  // ボタンの状態を読む。aria-pressed が無いボタン（投稿など）は見た目の変化と高評価数で判定する
  function stateOf(host) {
    const b = host.hasAttribute('aria-pressed') ? host : host.querySelector('[aria-pressed]');
    const pressed = b ? b.getAttribute('aria-pressed') === 'true' : null;
    const sig = [...host.querySelectorAll('path')].map((p) => p.getAttribute('d') || '').join('|') + '#' +
      [...host.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join('|') + '#' +
      (host.className || '') + (host.hasAttribute('active') ? 'A' : '') + (host.hasAttribute('is-toggled') ? 'T' : '');
    return { pressed, sig };
  }

  function voteCount(scope) {
    const el = scope && scope.querySelector('#vote-count-middle, #vote-count-left');
    if (!el) return null;
    const s = (el.getAttribute('aria-label') || txt(el)).replace(/,/g, '');
    if (/[万千億KMB]/i.test(s)) return null; // 丸められた数は使えない
    const m = s.match(/\d+/);
    return m ? +m[0] : null;
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const btn = t.closest('button, a, tp-yt-paper-button');
    if (!btn || btn.closest(EXCLUDE)) return;
    const host = btn.closest(LIKE_HOST);
    if (!host) return;
    const post = host.closest(POST_HOST);
    // ページの種類・中身はクリックした瞬間に覚えておく（ショートはスクロールで変わるため）
    const item = post ? extractPost(post)
      : location.pathname.startsWith('/shorts/') ? extractShort(host)
      : location.pathname === '/watch' ? extractWatch()
      : null;
    if (!item) {
      if (post) toast('いいね引き出し：この投稿のURLが読み取れませんでした');
      return;
    }
    const before = stateOf(host);
    const vBefore = voteCount(post);
    const refind = () => (post && post.isConnected ? post.querySelector('#like-button, like-button-view-model') : null);
    setTimeout(() => handleLike(host, refind, before, vBefore, post, item), 700);
  }, true);

  async function handleLike(hostRef, refind, before, vBefore, post, item) {
    if (!alive()) { toast('いいね引き出し：拡張機能が更新されました。ページを再読み込みしてね'); return; }
    const host = hostRef.isConnected ? hostRef : refind();
    let liked = null;
    if (host) {
      const after = stateOf(host);
      if (before.pressed !== null && after.pressed !== null) {
        if (after.pressed === before.pressed) return; // ログインしていない等で変わらなかった
        liked = after.pressed;
      } else {
        const vAfter = voteCount(post);
        if (vBefore !== null && vAfter !== null && vAfter !== vBefore) liked = vAfter > vBefore;
        else if (after.sig !== before.sig) liked = !(await has(item.id));
        else {
          if (item.type === 'post') toast('いいね引き出し：投稿のいいねを判定できませんでした');
          return;
        }
      }
    } else {
      liked = !(await has(item.id));
    }
    if (liked) {
      const r = await send({ type: 'upsert', items: [item], mode: 'like' });
      if (r && r.ok) toast(item.type === 'post' ? '📥 投稿をいいね引き出しに追加しました' : '📥 いいね引き出しに追加しました');
    } else {
      const r = await send({ type: 'unlike', id: item.id });
      if (r && r.ok) toast(r.removed ? 'いいね引き出しから外しました' : 'いいね解除（フォルダ/メモがあるので引き出しには残しています）');
    }
  }

  async function has(id) {
    const r = await send({ type: 'has', id });
    return !!(r && r.has);
  }

  function extractWatch() {
    const id = new URL(location.href).searchParams.get('v');
    if (!id) return null;
    const meta = document.querySelector('ytd-watch-metadata');
    const title = txt(meta && meta.querySelector('#title h1, h1')) || document.title.replace(/ - YouTube$/, '');
    const chA = meta && meta.querySelector('#owner ytd-channel-name a, ytd-channel-name a');
    const v = document.querySelector('#movie_player video, video.html5-main-video');
    return {
      id, vid: id, type: 'video', title,
      channel: txt(chA), channelUrl: chA ? chA.href : '',
      duration: fmtDur(v && v.duration), thumb: thumbOf(id),
      url: `https://www.youtube.com/watch?v=${id}`
    };
  }

  function extractShort(host) {
    const m = location.pathname.match(/^\/shorts\/([\w-]{6,})/);
    if (!m) return null;
    const id = m[1];
    const reel = host.closest('ytd-reel-video-renderer') || document.querySelector('ytd-reel-video-renderer[is-active]') || document;
    const title =
      txt(reel.querySelector('yt-shorts-video-title-view-model, .ytShortsVideoTitleViewModelShortsVideoTitle, h2.title, #overlay h2')) ||
      document.title.replace(/ - YouTube$/, '');
    const chA = reel.querySelector('.ytReelChannelBarViewModelChannelName a, yt-reel-channel-bar-view-model a, ytd-channel-name a, a[href^="/@"]');
    const v = reel.querySelector('video') || document.querySelector('#shorts-player video');
    return {
      id, vid: id, type: 'short', title,
      channel: txt(chA), channelUrl: chA ? chA.href : '',
      duration: fmtDur(v && v.duration), thumb: thumbOf(id),
      url: `https://www.youtube.com/shorts/${id}`
    };
  }

  function extractPost(post) {
    const link = post.querySelector('#published-time-text a, a[href*="/post/"]');
    const m = (link && link.href.match(/\/post\/([\w-]+)/)) || location.pathname.match(/\/post\/([\w-]+)/);
    if (!m) return null;
    const pid = m[1];
    const author = post.querySelector('#author-text');
    const text = txt(post.querySelector('#content-text, #content'));
    const img = post.querySelector('#content-attachment img[src^="http"], ytd-backstage-image-renderer img[src^="http"]');
    const vA = post.querySelector('#content-attachment a[href*="watch?v="]');
    const vid = vA ? vidFromHref(vA.getAttribute('href')) : '';
    return {
      id: 'post:' + pid, vid: vid || '', type: 'post',
      title: text.slice(0, 120) || '(投稿)', text: text.slice(0, 2000),
      channel: txt(author), channelUrl: author ? author.href : '',
      thumb: img ? img.src : (vid ? thumbOf(vid) : ''),
      url: `https://www.youtube.com/post/${pid}`
    };
  }

  // ---------- 「高く評価した動画」一覧からの一括取り込み ----------
  const isLikedList = () => location.pathname === '/playlist' && new URLSearchParams(location.search).get('list') === 'LL';
  const rowsExist = () => !!document.querySelector('ytd-playlist-video-renderer, ytd-browse yt-lockup-view-model');

  let importBtn = null, importing = false, cancel = false;

  function ensureImportButton() {
    if (!isLikedList()) {
      if (importing) cancel = true;
      if (importBtn) importBtn.remove();
      importBtn = null;
      return;
    }
    if (importBtn && importBtn.isConnected) return;
    importBtn = document.createElement('button');
    Object.assign(importBtn.style, {
      position: 'fixed', right: '24px', bottom: '24px', zIndex: 2147483646,
      background: '#ff0033', color: '#fff', border: 'none', borderRadius: '24px',
      padding: '12px 20px', font: 'bold 14px "Roboto","Noto Sans JP",sans-serif',
      cursor: 'pointer', boxShadow: '0 4px 16px rgba(0,0,0,.4)'
    });
    importBtn.textContent = '📥 いいねを引き出しに全部取り込む';
    importBtn.addEventListener('click', () => {
      if (importing) { cancel = true; importBtn.textContent = '中断しています…'; }
      else runImport();
    });
    document.body.appendChild(importBtn);
  }

  function addRow(seen, row, a) {
    if (!a) return;
    const href = a.getAttribute('href') || a.href || '';
    const id = vidFromHref(href);
    if (!id || seen.has(id)) return;
    const title = (a.getAttribute('title') || txt(row.querySelector('#video-title, h3')) || txt(a)).trim();
    if (!title || /^\[(非公開|削除|Private|Deleted)/i.test(title)) return;
    const chA = row.querySelector('ytd-channel-name a, #channel-name a, a[href^="/@"], a[href^="/channel/"]');
    const durRaw = txt(row.querySelector('ytd-thumbnail-overlay-time-status-renderer, badge-shape, .yt-badge-shape__text'));
    const isShort = /short|ショート/i.test(durRaw) || /\/shorts\//.test(href);
    const duration = (durRaw.match(/\d+(?::\d{2}){1,2}/) || [''])[0];
    seen.set(id, {
      id, vid: id, type: isShort ? 'short' : 'video', title,
      channel: txt(chA), channelUrl: chA ? chA.href : '',
      duration, thumb: thumbOf(id),
      url: isShort ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`
    });
  }

  function collect(seen) {
    const rows = document.querySelectorAll('ytd-playlist-video-renderer');
    if (rows.length) {
      rows.forEach((row) => addRow(seen, row, row.querySelector('a#video-title') || row.querySelector('a[href*="watch?v="]')));
    } else {
      document.querySelectorAll('ytd-browse yt-lockup-view-model, ytd-browse ytd-rich-item-renderer')
        .forEach((row) => addRow(seen, row, row.querySelector('a[href*="watch?v="], a[href*="/shorts/"]')));
    }
  }

  async function runImport() {
    importing = true;
    cancel = false;
    const set = (t) => { if (importBtn) importBtn.textContent = t; };
    set('一覧の読み込みを待っています…');
    for (let i = 0; i < 30 && !rowsExist() && !cancel; i++) await sleep(500);
    if (!rowsExist()) {
      set('動画が見つかりません（YouTubeにログインしているか確認してね）');
      importing = false;
      return;
    }
    const startY = window.scrollY;
    const seen = new Map();
    let last = -1, stable = 0;
    while (!cancel && stable < 6) {
      collect(seen);
      if (seen.size === last) stable++;
      else { stable = 0; last = seen.size; }
      set(`取り込み中… ${seen.size}件（クリックで中断）`);
      if (!document.querySelector('ytd-continuation-item-renderer') && stable >= 2) break;
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(800);
    }
    collect(seen);
    const items = [...seen.values()];
    set(`保存中… ${items.length}件`);
    const r = await send({ type: 'upsert', items, mode: 'import' });
    importing = false;
    if (!r || !r.ok) { set('保存に失敗しました。ページを再読み込みしてもう一度試してね'); return; }
    set(`✅ ${items.length}件を確認（新しく ${r.added}件 追加）`);
    window.scrollTo(0, startY);
  }

  // ---------- 作品集め用：投稿ページのコメント欄から投稿者本人のリンクを読む ----------
  function linksIn(el) {
    const out = [];
    if (!el) return out;
    for (const a of el.querySelectorAll('a[href]')) {
      let h = '';
      try {
        const u = new URL(a.href);
        if (/(^|\.)youtube\.com$/.test(u.hostname)) {
          if (u.pathname !== '/redirect') continue;
          h = u.searchParams.get('q') || '';
        } else h = u.href;
      } catch (e) { continue; }
      if (h && !out.includes(h)) out.push(h);
    }
    return out;
  }

  let scanning = false;
  async function runScan() {
    if (scanning) return;
    scanning = true;
    const pid = (location.pathname.match(/^\/post\/([\w-]+)/) || [])[1];
    const report = (links) => send({ type: 'scanResult', postId: 'post:' + pid, links }).then(() => { scanning = false; });
    let post = null;
    for (let i = 0; i < 40 && !(post = document.querySelector('ytd-backstage-post-renderer')); i++) await sleep(300);
    if (!post) return report([]);
    const ownerA = post.querySelector('#author-text');
    const ownerHref = ownerA ? ownerA.getAttribute('href') : '';
    const fromPost = linksIn(post.querySelector('#content-text'));
    if (fromPost.length) return report(fromPost);
    let last = -1, stable = 0;
    for (let i = 0; i < 40 && stable < 6; i++) {
      const threads = document.querySelectorAll('ytd-comment-thread-renderer');
      for (const t of threads) {
        const a = t.querySelector('#author-text');
        if (!a || !ownerHref || a.getAttribute('href') !== ownerHref) continue;
        const ls = linksIn(t.querySelector('#content-text'));
        if (ls.length) return report(ls);
      }
      if (threads.length === last) stable++;
      else { stable = 0; last = threads.length; }
      window.scrollTo(0, document.documentElement.scrollHeight);
      await sleep(1000);
    }
    report([]);
  }

  // ---------- 起動 ----------
  function onNav() {
    if (location.pathname.startsWith('/post/') && /ytdrawer-scan/.test(location.hash)) { runScan(); return; }
    ensureImportButton();
    if (isLikedList() && /ytdrawer-import/.test(location.hash) && !importing) {
      history.replaceState(null, '', location.pathname + location.search);
      runImport();
    }
  }
  document.addEventListener('yt-navigate-finish', onNav);
  setInterval(ensureImportButton, 2000);
  onNav();
})();
