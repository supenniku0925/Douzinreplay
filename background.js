// YouTube いいね引き出し - background (保存処理はすべてここで順番に実行)
'use strict';

let chain = Promise.resolve();
function serial(fn) {
  const p = chain.then(fn);
  chain = p.catch(() => {});
  return p.catch((e) => ({ ok: false, error: String(e) }));
}

const getAll = () => chrome.storage.local.get({ videos: {}, folders: [] });

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
});

const META = ['vid', 'type', 'title', 'channel', 'channelUrl', 'duration', 'thumb', 'url', 'text'];

function fresh(it, likedAt, approx, now) {
  return {
    id: it.id,
    vid: it.vid || '',
    type: it.type || 'video',
    title: it.title || '(タイトル不明)',
    channel: it.channel || '',
    channelUrl: it.channelUrl || '',
    duration: it.duration || '',
    thumb: it.thumb || '',
    url: it.url || '',
    text: it.text || '',
    likedAt,
    approx,
    addedAt: now,
    watched: false,
    folders: [],
    memo: ''
  };
}

const handlers = {
  // いいね / 一括取り込み
  async upsert({ items, mode }) {
    const { videos } = await getAll();
    const now = Date.now();
    let added = 0;
    let cursor = now; // 一括取り込みは「新しい順」に並んでいる前提で時刻を割り振る
    for (const it of items || []) {
      if (!it || !it.id) continue;
      const ex = videos[it.id];
      if (ex) {
        for (const k of META) if (it[k]) ex[k] = it[k];
        if (mode === 'like') {
          ex.likedAt = now;
          ex.approx = false;
          delete ex.unliked;
        } else if (it.likedAt && ex.approx) {
          ex.likedAt = it.likedAt; // 履歴から正確な日時がわかった
          ex.approx = false;
        } else if (ex.likedAt < cursor) {
          cursor = ex.likedAt;
        }
      } else {
        if (mode === 'import' && it.likedAt) {
          videos[it.id] = fresh(it, it.likedAt, false, now);
        } else if (mode === 'import') {
          cursor -= 1000;
          videos[it.id] = fresh(it, cursor, true, now);
        } else {
          videos[it.id] = fresh(it, now, false, now);
          if (mode === 'like' && videos[it.id].type === 'post' && typeof autoResolve === 'function') autoResolve(it.id);
        }
        added++;
      }
    }
    await chrome.storage.local.set({ videos });
    return { ok: true, added, total: Object.keys(videos).length };
  },

  // いいね解除：フォルダやメモがあれば残す、なければ消す
  async unlike({ id }) {
    const { videos } = await getAll();
    const ex = videos[id];
    if (!ex) return { ok: true, removed: false };
    if ((ex.folders && ex.folders.length) || ex.memo) ex.unliked = true;
    else delete videos[id];
    await chrome.storage.local.set({ videos });
    return { ok: true, removed: !videos[id] };
  },

  async has({ id }) {
    const { videos } = await getAll();
    return { ok: true, has: !!videos[id] && !videos[id].unliked };
  },

  async update({ ids, set }) {
    const { videos } = await getAll();
    const allowed = {};
    if (set && 'watched' in set) allowed.watched = !!set.watched;
    if (set && 'memo' in set) allowed.memo = String(set.memo || '').slice(0, 1000);
    for (const id of ids || []) if (videos[id]) Object.assign(videos[id], allowed);
    await chrome.storage.local.set({ videos });
    return { ok: true };
  },

  async folderToggle({ ids, folderId, on }) {
    const { videos } = await getAll();
    for (const id of ids || []) {
      const v = videos[id];
      if (!v) continue;
      const fs = new Set(v.folders || []);
      if (on) fs.add(folderId);
      else fs.delete(folderId);
      v.folders = [...fs];
    }
    await chrome.storage.local.set({ videos });
    return { ok: true };
  },

  async remove({ ids }) {
    const { videos } = await getAll();
    for (const id of ids || []) delete videos[id];
    await chrome.storage.local.set({ videos });
    return { ok: true };
  },

  async createFolder({ name }) {
    const { folders } = await getAll();
    const f = {
      id: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: String(name || '').trim().slice(0, 40) || '新しいフォルダ'
    };
    folders.push(f);
    await chrome.storage.local.set({ folders });
    return { ok: true, folder: f };
  },

  async renameFolder({ id, name }) {
    const { folders } = await getAll();
    const f = folders.find((x) => x.id === id);
    if (f && String(name || '').trim()) f.name = String(name).trim().slice(0, 40);
    await chrome.storage.local.set({ folders });
    return { ok: true };
  },

  async moveFolder({ id, dir }) {
    const { folders } = await getAll();
    const i = folders.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i >= 0 && j >= 0 && j < folders.length) [folders[i], folders[j]] = [folders[j], folders[i]];
    await chrome.storage.local.set({ folders });
    return { ok: true };
  },

  async deleteFolder({ id }) {
    const { videos, folders } = await getAll();
    const nf = folders.filter((f) => f.id !== id);
    for (const v of Object.values(videos)) if (v.folders) v.folders = v.folders.filter((x) => x !== id);
    await chrome.storage.local.set({ videos, folders: nf });
    return { ok: true };
  },

  // JSONバックアップの読み込み（今のデータに足し合わせる）
  async importJSON({ data }) {
    const { videos, folders } = await getAll();
    const fids = new Set(folders.map((f) => f.id));
    for (const f of (data && Array.isArray(data.folders) ? data.folders : [])) {
      if (f && f.id && f.name && !fids.has(f.id)) {
        folders.push({ id: String(f.id), name: String(f.name).slice(0, 40) });
        fids.add(f.id);
      }
    }
    const list = Array.isArray(data && data.videos) ? data.videos : Object.values((data && data.videos) || {});
    const now = Date.now();
    let added = 0;
    for (const v of list) {
      if (!v || !v.id) continue;
      const ex = videos[v.id];
      const vf = (Array.isArray(v.folders) ? v.folders : []).filter((x) => fids.has(x));
      if (!ex) {
        const n = fresh(v, Number(v.likedAt) || now, !!v.approx, Number(v.addedAt) || now);
        n.watched = !!v.watched;
        n.memo = String(v.memo || '');
        n.folders = vf;
        if (v.unliked) n.unliked = true;
        videos[v.id] = n;
        added++;
      } else {
        ex.folders = [...new Set([...(ex.folders || []), ...vf])];
        if (v.watched) ex.watched = true;
        if (!ex.memo && v.memo) ex.memo = String(v.memo);
      }
    }
    // 作品の引き出し
    const { works } = await chrome.storage.local.get({ works: {} });
    const inW = data && data.works ? (Array.isArray(data.works) ? data.works : Object.values(data.works)) : [];
    for (const w of inW) {
      if (!w || !w.key) continue;
      const ex = works[w.key];
      if (!ex) works[w.key] = { ...w, posts: Array.isArray(w.posts) ? w.posts : [] };
      else {
        ex.posts = [...new Set([...(ex.posts || []), ...(w.posts || [])])];
        if (w.checked) ex.checked = true;
        if (!ex.memo && w.memo) ex.memo = w.memo;
      }
    }
    for (const v of list) {
      if (v && v.id && v.work && videos[v.id] && !videos[v.id].work) videos[v.id].work = v.work;
    }
    await chrome.storage.local.set({ videos, folders, works });
    return { ok: true, added, total: Object.keys(videos).length };
  },

  async clearAll() {
    await chrome.storage.local.set({ videos: {}, folders: [], works: {}, workJob: null });
    return { ok: true };
  }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const h = msg && handlers[msg.type];
  if (!h) return false;
  serial(() => h(msg)).then(sendResponse);
  return true;
});

// 作品の引き出し
importScripts('works.js');
