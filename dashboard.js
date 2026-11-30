// YouTube いいね引き出し - 一覧画面
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const op = (msg) => chrome.runtime.sendMessage(msg);

const UI_KEY = 'ytdrawer-ui';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(UI_KEY) || '{}'); } catch (e) { saved = {}; }
const S = Object.assign({ q: '', sort: 'new', status: 'all', type: 'all', folder: 'all', channel: null, seed: 1, tab: 'likes', wkind: 'all' }, saved, { q: '' });

let videos = {};
let works = {};
let workJob = null;
let folders = [];
let view = [];
let limit = 120;
let lastIdx = -1;
const selected = new Set();
const PAGE = 120;

function saveUI() {
  const { sort, status, type, folder, channel, seed, tab, wkind } = S;
  try { localStorage.setItem(UI_KEY, JSON.stringify({ sort, status, type, folder, channel, seed, tab, wkind })); } catch (e) {}
}

// ---------- 読み込み ----------
async function load() {
  const d = await chrome.storage.local.get({ videos: {}, folders: [], works: {}, workJob: null });
  videos = d.videos;
  folders = d.folders;
  works = d.works;
  workJob = d.workJob;
  if (S.folder !== 'all' && S.folder !== 'none' && !folders.some((f) => f.id === S.folder)) S.folder = 'all';
  $('#sort').value = S.sort;
  $('#status').value = S.status;
  $('#type').value = S.type;
  render();
}

let raf = 0;
function scheduleRender() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(render);
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.videos) videos = ch.videos.newValue || {};
  if (ch.folders) folders = ch.folders.newValue || [];
  if (ch.works) works = ch.works.newValue || {};
  if (ch.workJob) workJob = ch.workJob.newValue || null;
  for (const id of [...selected]) if (!videos[id]) selected.delete(id);
  scheduleRender();
});

// ---------- 絞り込み ----------
function hash(str) {
  let x = (2166136261 ^ S.seed) >>> 0;
  for (let i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 16777619); }
  return x >>> 0;
}

function computeView() {
  let arr = Object.values(videos);
  if (S.folder === 'none') arr = arr.filter((v) => !(v.folders || []).length);
  else if (S.folder !== 'all') arr = arr.filter((v) => (v.folders || []).includes(S.folder));
  if (S.channel) arr = arr.filter((v) => v.channel === S.channel);
  if (S.status === 'watched') arr = arr.filter((v) => v.watched);
  else if (S.status === 'unwatched') arr = arr.filter((v) => !v.watched);
  if (S.type !== 'all') arr = arr.filter((v) => (v.type || 'video') === S.type);
  const terms = S.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) {
    arr = arr.filter((v) => {
      const hay = `${v.title} ${v.channel} ${v.memo} ${v.text}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  const by = {
    new: (a, b) => b.likedAt - a.likedAt,
    old: (a, b) => a.likedAt - b.likedAt,
    title: (a, b) => (a.title || '').localeCompare(b.title || '', 'ja'),
    channel: (a, b) => (a.channel || '').localeCompare(b.channel || '', 'ja') || b.likedAt - a.likedAt,
    random: (a, b) => hash(a.id) - hash(b.id)
  };
  arr.sort(by[S.sort] || by.new);
  return arr;
}

// ---------- 描画 ----------
function render() {
  document.body.classList.toggle('works', S.tab === 'works');
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.tab));
  $('#likesBar').hidden = S.tab === 'works';
  $('#worksBar').hidden = S.tab !== 'works';
  $('#q').placeholder = S.tab === 'works' ? '作品名・ショップ・メモで検索（/ キー）' : 'タイトル・チャンネル・メモで検索（/ キー）';
  $('#status').options[1].text = S.tab === 'works' ? '未チェックだけ' : '未視聴だけ';
  $('#status').options[2].text = S.tab === 'works' ? 'チェック済みだけ' : '視聴済みだけ';
  $('#status').options[0].text = S.tab === 'works' ? 'チェック：すべて' : '視聴：すべて';
  if (S.tab === 'works') {
    selected.clear();
    renderWorks();
    renderSel();
    return;
  }
  $('#failed').hidden = true;
  renderSide();
  renderGrid();
  renderSel();
}

function renderMain() {
  if (S.tab === 'works') renderWorks();
  else renderGrid();
}

function renderSide() {
  const all = Object.values(videos);
  const cnt = { all: all.length, none: 0 };
  for (const v of all) {
    const fs = v.folders || [];
    if (!fs.length) cnt.none++;
    for (const id of fs) cnt[id] = (cnt[id] || 0) + 1;
  }
  const li = (id, name, n, edit) =>
    `<li class="${S.folder === id ? 'on' : ''}${edit ? ' edit' : ''}" data-f="${esc(id)}">` +
    `<span class="nm" title="${esc(name)}">${esc(name)}</span><span class="n">${n}</span>` +
    (edit
      ? `<span class="fe"><button data-fa="play" title="このフォルダをまとめて再生">▶</button><button data-fa="rename" title="名前を変える">✎</button><button data-fa="del" title="フォルダを消す（動画は消えません）">✕</button></span>`
      : '') +
    '</li>';
  $('#folders').innerHTML =
    li('all', 'すべて', cnt.all) + li('none', '未分類', cnt.none) +
    folders.map((f) => li(f.id, '📁 ' + f.name, cnt[f.id] || 0, true)).join('');

  const cm = new Map();
  for (const v of all) if (v.channel) cm.set(v.channel, (cm.get(v.channel) || 0) + 1);
  let chs = [...cm].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'));
  const cq = $('#chq').value.trim().toLowerCase();
  if (cq) chs = chs.filter(([c]) => c.toLowerCase().includes(cq));
  $('#channels').innerHTML = chs.slice(0, 400).map(([c, n]) =>
    `<li class="${S.channel === c ? 'on' : ''}" data-c="${esc(c)}"><span class="nm" title="${esc(c)}">${esc(c)}</span><span class="n">${n}</span></li>`
  ).join('');
}

function fmtDate(t) {
  const d = new Date(t);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

function card(v, i, fname) {
  const sel = selected.has(v.id);
  const thumb = v.thumb || (v.vid ? `https://i.ytimg.com/vi/${v.vid}/mqdefault.jpg` : '');
  const tb = v.type === 'short' ? '<span class="tb">ショート</span>' : v.type === 'post' ? '<span class="tb post">投稿</span>' : '';
  const chips = (v.folders || []).filter((id) => fname[id]).map((id) => `<span class="fc">${esc(fname[id])}</span>`).join('');
  const date = v.approx ? '<span title="一括取り込みした分は正確な日時がわかりません">一括取込</span>' : `<span>${fmtDate(v.likedAt)}</span>`;
  return `<article class="card${v.watched ? ' watched' : ''}${sel ? ' sel' : ''}" data-id="${esc(v.id)}" data-i="${i}">
  <div class="thumb" data-act="open">
    ${thumb ? `<img loading="lazy" src="${esc(thumb)}" alt="">` : `<div class="ph">${esc((v.text || v.title).slice(0, 120))}</div>`}
    ${v.duration ? `<span class="dur">${esc(v.duration)}</span>` : ''}${tb}
    ${v.watched ? '<span class="wb">視聴済み</span>' : ''}${v.unliked ? '<span class="ub">いいね解除済み</span>' : ''}
    <span class="chk" data-act="sel" title="選択（Shift+クリックで範囲選択）"></span>
  </div>
  <div class="body">
    <div class="title" data-act="open" title="${esc(v.title)}">${esc(v.title)}</div>
    <div class="ch">${v.channel ? `<span data-act="ch" title="このチャンネルで絞り込み">${esc(v.channel)}</span>` : ''}</div>
    <div class="meta">${date}${chips}</div>
    ${v.work && v.work.key && works[v.work.key] ? `<div class="meta"><span class="wk" data-act="work" title="作品の販売ページを開く">🎬 ${esc(works[v.work.key].title)}</span></div>` : ''}
    ${v.memo ? `<div class="memo">📝 ${esc(v.memo)}</div>` : ''}
  </div>
  <div class="acts">
    <button data-act="watch" title="${v.watched ? '未視聴に戻す' : '視聴済みにする'}">${v.watched ? '↺ 未視聴' : '✓ 見た'}</button>
    <button data-act="folder" title="フォルダに入れる">📁</button>
    <button data-act="memo" title="メモ">📝</button>
    ${v.images && v.images.length ? `<button data-act="imgs" title="投稿の画像を見る">🖼 ${v.images.length}</button>` : ''}
    <button data-act="del" title="引き出しから削除">🗑</button>
  </div>
</article>`;
}

function renderGrid() {
  view = computeView();
  const total = Object.keys(videos).length;
  $('#count').textContent = `${view.length}件` + (view.length !== total ? ` ／ 全${total}件` : '');
  $('#chip').innerHTML = S.channel ? `<span class="fchip">${esc(S.channel)}<button id="clrCh" title="チャンネルの絞り込みを外す">✕</button></span>` : '';
  const fname = Object.fromEntries(folders.map((f) => [f.id, f.name]));
  $('#grid').innerHTML = view.slice(0, limit).map((v, i) => card(v, i, fname)).join('');
  $('#more').innerHTML = view.length > limit ? `<button id="btnMore">もっと見る（残り ${view.length - limit}件）</button>` : '';

  const empty = $('#empty');
  if (!total) {
    empty.hidden = false;
    empty.innerHTML = `<h2>まだ空っぽです</h2>
      <p>YouTubeで 👍（高く評価）を押すと、ここに自動で入ります。ショートやチャンネルの投稿もOK。</p>
      <p>今までにいいねした分は、右上の <b>「いいね一覧から取り込む」</b> でまとめて入れられます。</p>`;
  } else if (!view.length) {
    empty.hidden = false;
    empty.innerHTML = '<p>条件に合うものがありません</p>';
  } else {
    empty.hidden = true;
  }
}

// ---------- 作品の引き出し ----------
const REASON = {
  nolink: '作品リンクが見つかりませんでした',
  needscan: 'コメント欄はまだ調べていません',
  error: '投稿ページが読めませんでした',
  notitle: '販売ページのタイトルが取れませんでした',
  agecheck: 'FANZAの年齢確認が必要です'
};

function computeWorks() {
  let arr = Object.values(works);
  if (S.wkind === 'work') arr = arr.filter((w) => w.kind !== 'image');
  else if (S.wkind === 'image') arr = arr.filter((w) => w.kind === 'image');
  if (S.status === 'watched') arr = arr.filter((w) => w.checked);
  else if (S.status === 'unwatched') arr = arr.filter((w) => !w.checked);
  const terms = S.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) {
    arr = arr.filter((w) => {
      const hay = `${w.title} ${w.rawTitle} ${w.shop} ${w.memo}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  const by = {
    new: (a, b) => b.addedAt - a.addedAt,
    old: (a, b) => a.addedAt - b.addedAt,
    title: (a, b) => (a.title || '').localeCompare(b.title || '', 'ja'),
    channel: (a, b) => (a.shop || '').localeCompare(b.shop || '', 'ja') || b.addedAt - a.addedAt,
    random: (a, b) => hash(a.key) - hash(b.key)
  };
  arr.sort(by[S.sort] || by.new);
  return arr;
}

function workImages(w) {
  if (w.kind === 'image') return w.images || [];
  const out = [];
  for (const pid of w.posts || []) for (const u of (videos[pid] && videos[pid].images) || []) if (!out.includes(u)) out.push(u);
  return out;
}

function workCard(w) {
  const isImg = w.kind === 'image';
  const imgs = workImages(w);
  const thumb = w.thumb || imgs[0] || '';
  return `<article class="card${w.checked ? ' checked' : ''}" data-key="${esc(w.key)}">
  <div class="thumb" data-wact="open" title="${isImg ? '画像を見る' : '販売ページを開く'}">
    ${thumb ? `<img loading="lazy" src="${esc(thumb)}" alt="">` : `<div class="ph">${esc(w.title)}</div>`}
    ${w.shop ? `<span class="shop${isImg ? ' img' : ''}">${esc(w.shop)}</span>` : ''}
    ${imgs.length ? `<span class="imgn">🖼 ${imgs.length}</span>` : ''}
    ${w.provisional && !isImg ? '<span class="prov" title="販売ページのタイトルが取れなかったので、投稿の見出しを仮に使っています">仮の名前</span>' : ''}
    ${w.checked ? '<span class="wb">チェック済み</span>' : ''}
  </div>
  <div class="body">
    <div class="title" data-wact="open" title="${esc(w.rawTitle || w.title)}">${esc(w.title)}</div>
    ${w.note ? `<div class="note">⚠ ${esc(w.note)}</div>` : ''}
    <div class="meta"><span>${fmtDate(w.addedAt)}</span><button class="srcbtn" data-wact="src" title="この作品を紹介していたYouTubeの投稿を開く">元の投稿 ${(w.posts || []).length}件</button></div>
    ${w.memo ? `<div class="memo">📝 ${esc(w.memo)}</div>` : ''}
  </div>
  <div class="acts">
    <button data-wact="check" title="${w.checked ? 'チェックを外す' : 'チェック済みにする'}">${w.checked ? '↺ 外す' : '✓ チェック'}</button>
    <button data-wact="search" title="作品名でGoogle・とらのあなを検索">🔎 探す</button>
    <button data-wact="memo" title="メモ">📝</button>
    <button data-wact="rename" title="作品名を手で直す">✎</button>
    ${imgs.length && !isImg ? `<button data-wact="imgs" title="投稿の画像を見る">🖼</button>` : ''}
    ${isImg ? '<button data-wact="scan" title="コメント欄に作品リンクがないか調べる">🔍 コメント欄</button>' : '<button data-wact="retry" title="もう一度調べる">🔄</button>'}
    ${w.provisional && !isImg ? '<button data-wact="trail" title="拡張がたどった経路をコピー（不具合の報告用）">📋</button>' : ''}
    <button data-wact="del" title="作品の引き出しから削除">🗑</button>
  </div>
</article>`;
}

function renderWorks() {
  document.querySelectorAll('#wkind button').forEach((b) => b.classList.toggle('on', b.dataset.k === S.wkind));
  const arr = computeWorks();
  const total = Object.keys(works).length;
  view = [];
  $('#wcount').textContent = `${arr.length}件` + (arr.length !== total ? ` ／ 全${total}件` : '');
  const posts = Object.values(videos).filter((v) => v.type === 'post');
  const pending = posts.filter((v) => !v.work || v.work.status === 'needscan' || !Array.isArray(v.images)).length;
  const j = workJob;
  const running = !!(j && j.running);
  $('#btnStop').hidden = !running;
  $('#btnCollect').disabled = running;
  $('#btnRetry').disabled = running;
  $('#btnCollect').textContent = pending ? `作品名を集める（未処理 ${pending}件）` : '作品名を集める';
  $('#jobInfo').textContent = running
    ? `調べています… ${j.done || 0} / ${j.total || 0}（作品名が取れた ${j.ok || 0}件）${j.current ? '：' + j.current.slice(0, 30) : ''}`
    : (j && j.finishedAt && Date.now() - j.finishedAt < 10 * 60 * 1000 ? `${j.stopped ? '中断しました' : '完了'}：${j.done || 0}件中 ${j.ok || 0}件の作品名が取れました` : '');

  $('#grid').innerHTML = arr.slice(0, limit).map(workCard).join('');
  $('#more').innerHTML = arr.length > limit ? `<button id="btnMore">もっと見る（残り ${arr.length - limit}件）</button>` : '';
  const empty = $('#empty');
  if (!total) {
    empty.hidden = false;
    empty.innerHTML = posts.length
      ? `<h2>作品の引き出しはまだ空です</h2><p>右上の <b>「作品名を集める」</b> を押すと、いいねした投稿（${posts.length}件）から作品のリンクをたどって、販売ページのタイトルを集めます。</p><p>コメント欄にリンクがある投稿は、小さいウィンドウで投稿を開いて読みます。終わるまでそのウィンドウは閉じないでね。</p>`
      : '<h2>作品の引き出しはまだ空です</h2><p>先に「いいね」タブで、いいねした投稿を取り込んでください。</p>';
  } else if (!arr.length) {
    empty.hidden = false;
    empty.innerHTML = '<p>条件に合う作品がありません</p>';
  } else empty.hidden = true;

  // 作品が取れなかった投稿
  const failed = posts.filter((v) => v.work && REASON[v.work.status] && !(v.work.key && works[v.work.key]))
    .sort((a, b) => b.likedAt - a.likedAt);
  const fd = $('#failed');
  fd.hidden = !failed.length;
  if (failed.length) {
    fd.querySelector('summary').textContent = `作品が見つからなかった投稿 ${failed.length}件`;
    $('#failedList').innerHTML = failed.slice(0, 300).map((v) =>
      `<li data-id="${esc(v.id)}"><span class="ft" title="${esc(v.title)}">${esc(v.title)}</span><span class="fr">${esc(v.work.msg || REASON[v.work.status])}</span><button data-fact="open">投稿を開く</button><button data-fact="trail" title="拡張がたどった経路をコピー（不具合の報告用）">経路をコピー</button><button data-fact="retry">🔄</button></li>`
    ).join('');
  }
}

function renderSel() {
  document.body.classList.toggle('selecting', selected.size > 0);
  $('#selbar').hidden = selected.size === 0;
  $('#seln').textContent = `${selected.size}件選択中`;
}

function refreshSelClasses() {
  document.querySelectorAll('#grid .card').forEach((el) => el.classList.toggle('sel', selected.has(el.dataset.id)));
  renderSel();
}

// ---------- 操作 ----------
function openItem(v) {
  const url = v.url || (v.vid ? `https://www.youtube.com/watch?v=${v.vid}` : '');
  if (!url) return;
  window.open(url, '_blank', 'noopener');
  if (!v.watched) op({ type: 'update', ids: [v.id], set: { watched: true } });
}

function playItems(items) {
  const ids = [];
  for (const v of items) if (v.vid && v.type !== 'post' && !ids.includes(v.vid)) ids.push(v.vid);
  if (!ids.length) { toast('再生できる動画がありません'); return; }
  window.open('https://www.youtube.com/watch_videos?video_ids=' + ids.slice(0, 50).join(','), '_blank', 'noopener');
  if (ids.length > 50) toast(`YouTubeの上限のため、先頭50件を再生キューにしました（全${ids.length}件）`);
}

function toggleSel(id, idx, shift) {
  const on = !selected.has(id);
  if (shift && lastIdx >= 0) {
    const [a, b] = idx < lastIdx ? [idx, lastIdx] : [lastIdx, idx];
    for (let i = a; i <= b && i < view.length; i++) on ? selected.add(view[i].id) : selected.delete(view[i].id);
  } else {
    on ? selected.add(id) : selected.delete(id);
  }
  lastIdx = idx;
  refreshSelClasses();
}

async function removeWithUndo(ids) {
  const backup = ids.map((id) => videos[id]).filter(Boolean).map((v) => JSON.parse(JSON.stringify(v)));
  if (!backup.length) return;
  await op({ type: 'remove', ids });
  ids.forEach((id) => selected.delete(id));
  toast(`${backup.length}件を削除しました`, '元に戻す', () => op({ type: 'importJSON', data: { folders, videos: backup } }));
}

// フォルダ選択ポップアップ
const fpop = $('#fpop');
let fpopIds = [];
function openFolderPop(anchor, ids) {
  fpopIds = ids;
  fpop.style.width = '';
  const items = ids.map((id) => videos[id]).filter(Boolean);
  fpop.innerHTML = `<div class="ph">${items.length > 1 ? `${items.length}件を` : ''}フォルダに入れる / 外す</div>` +
    folders.map((f) => {
      const n = items.filter((v) => (v.folders || []).includes(f.id)).length;
      const mark = n === 0 ? '' : n === items.length ? '✓' : '–';
      return `<button data-fid="${esc(f.id)}" data-all="${n === items.length ? 1 : 0}"><span class="ck">${mark}</span>${esc(f.name)}</button>`;
    }).join('') +
    `<button data-fid="__new"><span class="ck">＋</span>新しいフォルダ…</button>`;
  fpop.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = 240;
  fpop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  const h = fpop.offsetHeight;
  fpop.style.top = (r.bottom + h + 8 < innerHeight ? r.bottom + 4 : Math.max(8, r.top - h - 4)) + 'px';
  fpop.style.right = 'auto';
}

fpop.addEventListener('click', async (e) => {
  const sb = e.target.closest('button[data-sk]');
  if (sb) { doSearch(sb.dataset.sk); return; }
  const b = e.target.closest('button[data-fid]');
  if (!b) return;
  let fid = b.dataset.fid;
  let on = b.dataset.all !== '1';
  if (fid === '__new') {
    const name = prompt('新しいフォルダの名前');
    if (!name || !name.trim()) return;
    const r = await op({ type: 'createFolder', name });
    fid = r.folder.id;
    on = true;
  }
  await op({ type: 'folderToggle', ids: fpopIds, folderId: fid, on });
  const f = folders.find((x) => x.id === fid);
  fpop.hidden = true;
  toast(`${fpopIds.length}件を「${f ? f.name : 'フォルダ'}」${on ? 'に入れました' : 'から外しました'}`);
});

document.addEventListener('mousedown', (e) => {
  if (!fpop.hidden && !fpop.contains(e.target) && !e.target.closest('[data-act="folder"], [data-s="folder"], [data-wact="search"]')) fpop.hidden = true;
  const mp = $('#menuPop');
  if (!mp.hidden && !e.target.closest('.menu')) mp.hidden = true;
});

// トースト
let toastTimer;
function toast(msg, label, action) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>` + (label ? `<button>${esc(label)}</button>` : '');
  if (label) t.querySelector('button').onclick = () => { action(); t.classList.remove('show'); };
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), label ? 7000 : 3000);
}

// ---------- イベント ----------
$('#grid').addEventListener('click', async (e) => {
  const wEl = e.target.closest('[data-wact]');
  if (wEl) { onWorkAction(wEl, e); return; }
  const actEl = e.target.closest('[data-act]');
  if (!actEl) return;
  const cardEl = actEl.closest('.card');
  const id = cardEl.dataset.id;
  const idx = +cardEl.dataset.i;
  const v = videos[id];
  if (!v) return;
  const act = actEl.dataset.act;
  if (act === 'sel') { e.stopPropagation(); toggleSel(id, idx, e.shiftKey); return; }
  if (act === 'open') {
    if (selected.size || e.shiftKey) toggleSel(id, idx, e.shiftKey);
    else openItem(v);
    return;
  }
  if (act === 'imgs') { openLightbox(v.images || [], v.title, v.url); return; }
  if (act === 'work') {
    const w = works[v.work.key];
    if (w && w.url) window.open(w.url, '_blank', 'noopener');
    return;
  }
  if (act === 'ch') { S.channel = S.channel === v.channel ? null : v.channel; limit = PAGE; saveUI(); render(); scrollTo(0, 0); return; }
  if (act === 'watch') { op({ type: 'update', ids: [id], set: { watched: !v.watched } }); return; }
  if (act === 'folder') { openFolderPop(actEl, [id]); return; }
  if (act === 'memo') {
    const m = prompt('メモ（空にすると消えます）', v.memo || '');
    if (m !== null) op({ type: 'update', ids: [id], set: { memo: m.trim() } });
    return;
  }
  if (act === 'del') { removeWithUndo([id]); }
});

// Shift+クリックで文字が選択されてしまうのを防ぐ
$('#grid').addEventListener('mousedown', (e) => { if (e.shiftKey) e.preventDefault(); });

// サムネが取れない時は別サイズで再挑戦
$('#grid').addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG' || img.dataset.retry) return;
  img.dataset.retry = '1';
  const m = img.src.match(/\/vi\/([\w-]+)\//);
  if (m) img.src = `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg`;
}, true);

$('#more').addEventListener('click', (e) => {
  if (e.target.id === 'btnMore') { limit += PAGE; renderMain(); }
});
new IntersectionObserver((ents) => {
  if (!ents.some((x) => x.isIntersecting)) return;
  const n = S.tab === 'works' ? computeWorks().length : view.length;
  if (n > limit) { limit += PAGE; renderMain(); }
}, { rootMargin: '600px' }).observe($('#more'));

$('#chip').addEventListener('click', (e) => {
  if (e.target.id === 'clrCh') { S.channel = null; saveUI(); render(); }
});

let qTimer;
$('#q').addEventListener('input', () => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { S.q = $('#q').value; limit = PAGE; renderMain(); }, 150);
});
$('#chq').addEventListener('input', renderSide);

for (const key of ['sort', 'status', 'type']) {
  $('#' + key).addEventListener('change', (e) => {
    S[key] = e.target.value;
    if (key === 'sort' && S.sort === 'random') S.seed = (Math.random() * 1e9) | 0;
    limit = PAGE;
    saveUI();
    renderMain();
  });
}

$('#folders').addEventListener('click', async (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  const fid = li.dataset.f;
  const fa = e.target.closest('[data-fa]');
  if (fa) {
    e.stopPropagation();
    const f = folders.find((x) => x.id === fid);
    if (!f) return;
    const a = fa.dataset.fa;
    if (a === 'rename') {
      const n = prompt('フォルダの名前', f.name);
      if (n && n.trim()) op({ type: 'renameFolder', id: fid, name: n });
    } else if (a === 'del') {
      if (confirm(`フォルダ「${f.name}」を消しますか？\n（中の動画は消えません。未分類に戻ります）`)) {
        if (S.folder === fid) S.folder = 'all';
        op({ type: 'deleteFolder', id: fid });
      }
    } else if (a === 'up' || a === 'down') {
      op({ type: 'moveFolder', id: fid, dir: a === 'up' ? -1 : 1 });
    } else if (a === 'play') {
      playItems(Object.values(videos).filter((v) => (v.folders || []).includes(fid)).sort((x, y) => y.likedAt - x.likedAt));
    }
    return;
  }
  S.folder = fid;
  limit = PAGE;
  saveUI();
  render();
  scrollTo(0, 0);
});

$('#channels').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  S.channel = S.channel === li.dataset.c ? null : li.dataset.c;
  limit = PAGE;
  saveUI();
  render();
  scrollTo(0, 0);
});

$('#btnNewFolder').addEventListener('click', async () => {
  const name = prompt('新しいフォルダの名前');
  if (name && name.trim()) await op({ type: 'createFolder', name });
});

$('#btnImport').addEventListener('click', () => {
  window.open('https://www.youtube.com/playlist?list=LL#ytdrawer-import', '_blank');
  toast('YouTubeの「高く評価した動画」を開きました。自動で取り込みが始まります（始まらなければ右下の赤いボタン）');
});

$('#btnPlayView').addEventListener('click', () => playItems(view));
$('#btnSelView').addEventListener('click', () => {
  const all = view.every((v) => selected.has(v.id));
  view.forEach((v) => (all ? selected.delete(v.id) : selected.add(v.id)));
  refreshSelClasses();
});

$('#selbar').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-s]');
  if (!b) return;
  const ids = view.filter((v) => selected.has(v.id)).map((v) => v.id);
  // 表示外で選択されているものも含める
  for (const id of selected) if (!ids.includes(id)) ids.push(id);
  const s = b.dataset.s;
  if (s === 'play') playItems(ids.map((id) => videos[id]).filter(Boolean));
  else if (s === 'folder') openFolderPop(b, ids);
  else if (s === 'watched' || s === 'unwatched') op({ type: 'update', ids, set: { watched: s === 'watched' } });
  else if (s === 'del') { if (confirm(`${ids.length}件を引き出しから削除しますか？`)) removeWithUndo(ids); }
  else if (s === 'clear') { selected.clear(); refreshSelClasses(); }
});

// メニュー
$('#btnMenu').addEventListener('click', () => { $('#menuPop').hidden = !$('#menuPop').hidden; });
$('#menuPop').addEventListener('click', async (e) => {
  const m = e.target.closest('[data-m]');
  if (!m) return;
  $('#menuPop').hidden = true;
  const k = m.dataset.m;
  if (k === 'importPosts') {
    const { postsActivityUrl } = await chrome.storage.local.get({ postsActivityUrl: '' });
    window.open(postsActivityUrl || 'https://myactivity.google.com/page?hl=ja&page=youtube_posts_activity', '_blank');
    toast('「YouTube 投稿でのアクティビティ」を開きました。右下の赤いボタンを押すと取り込みます');
  } else if (k === 'export') {
    const data = { app: 'yt-iine-drawer', version: 2, exportedAt: new Date().toISOString(), folders, videos: Object.values(videos), works: Object.values(works) };
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    const d = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = `iine-drawer-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } else if (k === 'import') {
    $('#file').click();
  } else if (k === 'clearWatched') {
    const ids = Object.values(videos).filter((v) => v.watched).map((v) => v.id);
    if (!ids.length) { toast('視聴済みはありません'); return; }
    if (confirm(`視聴済みの ${ids.length}件を削除しますか？`)) removeWithUndo(ids);
  } else if (k === 'clear') {
    if (confirm('引き出しの中身とフォルダを全部削除します。よろしいですか？\n（念のため先にJSON書き出しがおすすめ）') && confirm('本当に全部消しますか？')) {
      await op({ type: 'clearAll' });
      selected.clear();
      S.folder = 'all';
      S.channel = null;
      saveUI();
    }
  }
});

$('#file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const r = await op({ type: 'importJSON', data });
    toast(r && r.ok ? `読み込みました（新しく ${r.added}件）` : '読み込みに失敗しました');
  } catch (err) {
    toast('JSONの形式が正しくありません');
  }
});

document.addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (e.key === '/' && !typing) { e.preventDefault(); $('#q').focus(); }
  if (e.key === 'Escape') {
    if (!fpop.hidden) fpop.hidden = true;
    else if (!$('#menuPop').hidden) $('#menuPop').hidden = true;
    else if (selected.size) { selected.clear(); refreshSelClasses(); }
    else if (typing) document.activeElement.blur();
  }
});

// ---------- 作品の引き出しの操作 ----------
function onWorkAction(el, e) {
  const card = el.closest('.card');
  const key = card.dataset.key;
  const w = works[key];
  if (!w) return;
  const a = el.dataset.wact;
  if (a === 'open') {
    if (w.kind === 'image') openLightbox(workImages(w), w.title, w.url);
    else if (w.url) window.open(w.url, '_blank', 'noopener');
  } else if (a === 'imgs') {
    const pid = (w.posts || [])[0];
    openLightbox(workImages(w), w.title, pid && videos[pid] ? videos[pid].url : '');
  } else if (a === 'search') {
    openSearchPop(el, w);
  } else if (a === 'scan') {
    startJob('scan', w.posts || []);
  }
  else if (a === 'src') {
    const pid = (w.posts || [])[0];
    const v = pid && videos[pid];
    window.open(v && v.url ? v.url : `https://www.youtube.com/post/${String(pid || '').replace(/^post:/, '')}`, '_blank', 'noopener');
  } else if (a === 'check') op({ type: 'workUpdate', keys: [key], set: { checked: !w.checked } });
  else if (a === 'memo') {
    const m = prompt('メモ（空にすると消えます）', w.memo || '');
    if (m !== null) op({ type: 'workUpdate', keys: [key], set: { memo: m.trim() } });
  } else if (a === 'rename') {
    const t = prompt('作品名', w.title);
    if (t && t.trim()) op({ type: 'workUpdate', keys: [key], set: { title: t.trim() } });
  } else if (a === 'retry') startJob('retry', w.posts || []);
  else if (a === 'trail') copyTrail(w.posts || []);
  else if (a === 'del') {
    if (confirm(`「${w.title}」を作品の引き出しから削除しますか？\n（元の投稿は「いいね」に残ります。再試行しても戻りません）`)) op({ type: 'workRemove', keys: [key] });
  }
}

async function copyTrail(ids) {
  const lines = [];
  for (const id of ids) {
    const v = videos[id];
    if (!v) continue;
    lines.push(`■ ${v.title}`);
    const wk = v.work || {};
    lines.push(`状態: ${wk.status || '未処理'} ${wk.msg || ''}`);
    for (const h of wk.trail || []) {
      if (h.post) lines.push(`投稿: ${h.post}（リンクの場所: ${h.where === 'comment' ? 'コメント' : '本文'}）\n  見つけたリンク: ${(h.links || []).join(' , ') || 'なし'}`);
      else if (h.via) lines.push(`→ ${h.url}\n  （${h.via} の行き先へ）`);
      else if (h.skipped) lines.push(`× ${h.url}\n  ${h.skipped}`);
      else if (h.err) lines.push(`→ ${h.url}\n  エラー: ${h.err}`);
      else lines.push(`→ ${h.url}\n  着いた先: ${h.final}（${h.status}, ${h.len}文字）\n  タイトル: ${h.title || '(なし)'}${h.pick ? '（' + h.pick + '）' : ''}`);
    }
  }
  const text = lines.join('\n');
  try { await navigator.clipboard.writeText(text); toast('経路をコピーしました。チャットに貼ってね'); }
  catch (e) { prompt('コピーしてね', text); }
}

async function startJob(mode, ids) {
  const r = await op({ type: 'startWorkJob', mode, ids });
  if (r && !r.ok) toast(r.error || '開始できませんでした');
  else toast(ids && ids.length ? 'もう一度調べています…' : '作品名を集めています。小さいウィンドウが開いたら、終わるまで閉じないでね');
}

$('#btnCollect').addEventListener('click', () => startJob('new'));
$('#btnRetry').addEventListener('click', () => startJob('retry'));
$('#btnStop').addEventListener('click', () => op({ type: 'stopWorkJob' }));

$('#failedList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fact]');
  if (!b) return;
  const id = b.closest('li').dataset.id;
  const v = videos[id];
  if (b.dataset.fact === 'open' && v) window.open(v.url, '_blank', 'noopener');
  if (b.dataset.fact === 'retry') startJob('retry', [id]);
  if (b.dataset.fact === 'trail') copyTrail([id]);
});

document.querySelector('.tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b || b.dataset.tab === S.tab) return;
  S.tab = b.dataset.tab;
  limit = PAGE;
  saveUI();
  render();
  scrollTo(0, 0);
});

$('#wkind').addEventListener('click', (e) => {
  const b = e.target.closest('[data-k]');
  if (!b) return;
  S.wkind = b.dataset.k;
  limit = PAGE;
  saveUI();
  renderWorks();
});

// ---------- 作品名で検索 ----------
// 検索のじゃまになる【】［］〔〕や --xx-- ～xx～ で囲まれた部分、絵文字、（単話）などを取り除く
function searchName(t) {
  let s = String(t || '');
  s = s.replace(/【[^】]*】|［[^］]*］|\[[^\]]*\]|〔[^〕]*〕|〈[^〉]*〉|≪[^≫]*≫|＜[^＞]*＞/g, ' ');
  s = s.replace(/(--+|－+|−−+|―+|─+|~+|〜+|～+)[^\n]*?(--+|－+|−−+|―+|─+|~+|〜+|～+)/g, ' ');
  s = s.replace(/[（(]\s*(単話|単行本|分冊版|フルカラー|カラー版?|完全版|DL版|デジタル版|電子版|特装版|通常版|新装版)\s*[)）]/g, ' ');
  s = s.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\uFE0F\uFE0E\u200D\u203C\u2049]/gu, ' ');
  s = s.replace(/[\s　]+/g, ' ').trim();
  return s || String(t || '').trim();
}

const SEARCH_SITES = [
  { k: 'google', label: 'momon-ga', url: (q) => 'https://momon-ga.com/?s=' + encodeURIComponent(q) },
  { k: 'tora', label: 'とらのあな（通販・成年）', url: (q) => 'https://ec.toranoana.jp/tora_r/ec/app/catalog/list?searchWord=' + encodeURIComponent(q) },
  { k: 'torad', label: 'hitomi.la', url: (q) => 'https://hitomi.la/search.html?language%3Ajapanese%20' + encodeURIComponent(q) }
];

function openSearchPop(anchor, w) {
  fpop.innerHTML = `<div class="ph">この言葉で検索（直してから押してもOK）</div>
    <input id="sq" class="sq" type="text" value="${esc(searchName(w.title))}">
    ${SEARCH_SITES.map((x) => `<button data-sk="${x.k}"><span class="ck">🔎</span>${esc(x.label)}</button>`).join('')}`;
  fpopIds = [];
  fpop.hidden = false;
  const r = anchor.getBoundingClientRect();
  const width = 300;
  fpop.style.width = width + 'px';
  fpop.style.left = Math.max(8, Math.min(r.left, innerWidth - width - 8)) + 'px';
  const h = fpop.offsetHeight;
  fpop.style.top = (r.bottom + h + 8 < innerHeight ? r.bottom + 4 : Math.max(8, r.top - h - 4)) + 'px';
  fpop.style.right = 'auto';
  const inp = $('#sq');
  inp.focus();
  inp.select();
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doSearch('google'); }
  });
}

function doSearch(k) {
  const site = SEARCH_SITES.find((x) => x.k === k);
  const q = ($('#sq') && $('#sq').value.trim()) || '';
  if (!site || !q) return;
  window.open(site.url(q), '_blank', 'noopener');
}

// ---------- 画像ビューアー ----------
const LB = { list: [], i: 0 };
function openLightbox(list, title, postUrl) {
  if (!list || !list.length) { toast('画像がありません'); return; }
  LB.list = list;
  LB.i = 0;
  $('#lbTitle').textContent = title || '';
  const a = $('#lbPost');
  a.hidden = !postUrl;
  if (postUrl) a.href = postUrl;
  $('#lightbox').hidden = false;
  showLb();
}
function showLb() {
  $('#lbImg').src = LB.list[LB.i];
  $('#lbCount').textContent = `${LB.i + 1} / ${LB.list.length}`;
  $('#lbPrev').hidden = $('#lbNext').hidden = LB.list.length < 2;
}
function stepLb(d) {
  if (LB.list.length < 2) return;
  LB.i = (LB.i + d + LB.list.length) % LB.list.length;
  showLb();
}
const closeLb = () => { $('#lightbox').hidden = true; $('#lbImg').removeAttribute('src'); };
$('#lbPrev').addEventListener('click', () => stepLb(-1));
$('#lbNext').addEventListener('click', () => stepLb(1));
$('#lbClose').addEventListener('click', closeLb);
$('#lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') closeLb(); });
$('#lbImg').addEventListener('click', () => stepLb(1));
document.addEventListener('keydown', (e) => {
  if ($('#lightbox').hidden) return;
  if (e.key === 'ArrowLeft') stepLb(-1);
  else if (e.key === 'ArrowRight') stepLb(1);
  else if (e.key === 'Escape') { e.stopImmediatePropagation(); closeLb(); }
}, true);

// 実行中の表示を更新するため、たまに描き直す
setInterval(() => { if (S.tab === 'works' && workJob && workJob.running) renderWorks(); }, 3000);

load();
