// =========================================================================
// CONSTANTS & STATE
// =========================================================================
const DB_NAME = 'FixWebVideoVaultDB';
const DB_VER = 1;
const STORE = 'videos';
const CATEGORIES = ['Semua', 'Favorit', 'Konten', 'Edukasi', 'Promo', 'Tutorial', 'Lainnya'];
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|ogg)$/i;
const META_FILENAME = 'library.json';
const MAX_BROWSER_UPLOAD_MB = 25;
const HARD_GH_LIMIT_MB = 100;

const DEFAULT_GH_OWNER = 'versibeta';
const DEFAULT_GH_REPO = 'fixweb-media';
const DEFAULT_GH_BRANCH = 'main';
const DEFAULT_GH_PATH = 'upload';
const CUSTOM_SITE_ORIGIN = 'https://media.fixweb.id';

let db = null;
let memoryFallback = [];
let localVideos = [];
let githubVideos = [];
let ghMetaMap = {};
let ghMetaSha = null;
let ghShareSet = new Set();
let ghCoverMap = {};
let videos = [];

let activeCategory = 'Semua';
let searchQuery = '';
let sortMode = 'newest';
let viewMode = 'list';
let thumbRatio = '9/16-cover';
let currentPlayingId = null;
let currentShareId = null;
let pendingDeleteId = null;
let deleteMode = 'single';
let draggedId = null;
let isSyncing = false;
let isAdminMode = false;

const safeStorage = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v ? JSON.parse(v) : d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
  },
  remove(k) {
    try { localStorage.removeItem(k); } catch {}
  }
};

function detectPagesDefaults() {
  const host = location.hostname || '';
  const segs = (location.pathname || '').split('/').filter(Boolean);
  let owner = DEFAULT_GH_OWNER;
  let repo = DEFAULT_GH_REPO;
  if (host.endsWith('.github.io')) {
    owner = owner || host.replace(/\.github\.io$/, '');
    if (segs.length > 0 && !segs[0].endsWith('.html')) {
      repo = segs[0];
    }
  }
  return { owner, repo, branch: DEFAULT_GH_BRANCH, path: DEFAULT_GH_PATH };
}

const detected = detectPagesDefaults();
const savedPrefs = safeStorage.get('fw_vault_prefs_v2', {});
const savedGh = safeStorage.get('fw_vault_gh', {});
let ghConfig = {
  owner: savedGh.owner || detected.owner || 'versibeta',
  repo: savedGh.repo || detected.repo || DEFAULT_GH_REPO,
  branch: savedGh.branch || detected.branch || DEFAULT_GH_BRANCH,
  path: (savedGh.path || detected.path || DEFAULT_GH_PATH).replace(/^\/+|\/+$/g, ''),
  token: savedGh.token || ''
};
sortMode = savedPrefs.sortMode || 'newest';
viewMode = savedPrefs.viewMode || 'list';
thumbRatio = savedPrefs.thumbRatio || '9/16-cover';

function openDB() {
  return new Promise((resolve) => {
    if (!window.indexedDB) { resolve(null); return; }
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains(STORE)) {
        d.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = (e) => { db = e.target.result; resolve(db); };
    req.onerror = () => resolve(null);
  });
}

async function dbGetAll() {
  if (!db) return [...memoryFallback];
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([...memoryFallback]);
  });
}

async function dbPut(item) {
  if (!db) {
    const i = memoryFallback.findIndex(x => x.id === item.id);
    if (i >= 0) memoryFallback[i] = item; else memoryFallback.push(item);
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function dbDelete(id) {
  if (!db) {
    memoryFallback = memoryFallback.filter(x => x.id !== id);
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function dbClearLocal() {
  if (!db) {
    memoryFallback = [];
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

function uid() {
  return 'v_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function formatDuration(sec) {
  if (!sec || isNaN(sec) || sec <= 0) return '--:--';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const rr = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${rr}` : `${mm}:${rr}`;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
}

function formatDate(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeFilename(name) {
  const extMatch = name.match(/(\.[^.]+)$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : '.mp4';
  const base = name.replace(/\.[^.]+$/, '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return (base || ('video-' + Date.now())) + ext;
}

function encodePath(path) {
  return path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

function cleanTitleFromFilename(name) {
  return name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || name;
}

function slugFromFilename(name) {
  const stem = String(name || '').replace(/\.[^.]+$/, '');
  const s = stem.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return s || 'video';
}

function getSiteBaseUrl() {
  const host = (window.location.hostname || '').toLowerCase();
  if (host && host !== 'localhost' && host !== '127.0.0.1' && !host.endsWith('.github.io')) {
    return window.location.origin;
  }
  if (CUSTOM_SITE_ORIGIN && (!host || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.github.io'))) {
    return CUSTOM_SITE_ORIGIN.replace(/\/+$/, '');
  }
  if (ghConfig.owner && ghConfig.repo) {
    const isUserSite = ghConfig.repo.toLowerCase() === (ghConfig.owner.toLowerCase() + '.github.io');
    return isUserSite
      ? `https://${ghConfig.owner}.github.io`
      : `https://${ghConfig.owner}.github.io/${ghConfig.repo}`;
  }
  return CUSTOM_SITE_ORIGIN;
}

function showToast(msg, type = 'info') {
  const wrap = document.getElementById('toastWrap');
  if (!wrap) return;
  const colors = {
    info: 'border-brand-cyan/40 bg-navy-900/95 text-slate-100',
    success: 'border-brand-lime/40 bg-navy-900/95 text-brand-lime',
    error: 'border-rose-500/40 bg-navy-900/95 text-rose-300'
  };
  const icons = { info: 'info', success: 'check-circle-2', error: 'alert-circle' };
  const isError = type === 'error';
  const el = document.createElement('div');
  el.className = `pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl border shadow-xl text-xs font-medium backdrop-blur-md animate-fade-up ${colors[type] || colors.info}`;

  const message = document.createElement('span');
  message.className = 'min-w-0 flex-1 whitespace-pre-wrap break-words';
  message.textContent = String(msg ?? '');

  const icon = document.createElement('i');
  icon.setAttribute('data-lucide', icons[type] || 'info');
  icon.className = 'w-4 h-4 shrink-0 mt-0.5';
  el.append(icon, message);

  if (isError) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'shrink-0 ml-1 -mr-1 p-1 rounded-md text-rose-200/80 hover:text-white hover:bg-white/10';
    close.setAttribute('aria-label', 'Tutup notifikasi');
    close.innerHTML = '<i data-lucide="x" class="w-4 h-4"></i>';
    close.addEventListener('click', () => el.remove());
    el.appendChild(close);
  }

  wrap.appendChild(el);
  if (window.lucide && typeof lucide.createIcons === 'function') {
    lucide.createIcons({ nodes: [el] });
  }
  if (!isError) {
    setTimeout(() => {
      if (!el.isConnected) return;
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3600);
  }
}

function getVideoSrc(v) {
  if (v.sourceType === 'github' || v.sourceType === 'url') return v.url || '';
  if (v._objectUrl) return v._objectUrl;
  if (v.blob instanceof Blob) {
    v._objectUrl = URL.createObjectURL(v.blob);
    return v._objectUrl;
  }
  return '';
}

function buildShareInfo(v) {
  const base = getSiteBaseUrl();
  if (v.sourceType === 'github' && v.filename) {
    const slug = slugFromFilename(v.filename);
    if (ghShareSet.has(slug)) {
      return {
        url: `${base}/share/${encodeURIComponent(slug)}.html`,
        hasOgPage: true,
        slug,
        coverUrl: ghCoverMap[slug] || `${base}/covers/${encodeURIComponent(slug)}.jpg`
      };
    }
  }
  const url = new URL(window.location.href);
  url.searchParams.set('v', v.filename || v.id);
  if (ghConfig.owner) url.searchParams.set('owner', ghConfig.owner);
  if (ghConfig.repo && ghConfig.repo !== DEFAULT_GH_REPO) url.searchParams.set('repo', ghConfig.repo);
  return {
    url: url.toString(),
    hasOgPage: false,
    slug: slugFromFilename(v.filename || v.title || 'video'),
    coverUrl: v.thumbnail && v.thumbnail.startsWith('http') ? v.thumbnail : ''
  };
}

function makeGradientThumb(title) {
  const palettes = [
    ['#06295c', '#00c8ff'],
    ['#09203f', '#537895'],
    ['#072d3d', '#c4f34d'],
    ['#1b1f4f', '#38bdf8'],
    ['#0b2545', '#2ec4b6']
  ];
  const idx = Math.abs([...String(title)].reduce((a, c) => a + c.charCodeAt(0), 0)) % palettes.length;
  const [c1, c2] = palettes[idx];
  return `linear-gradient(135deg, ${c1} 0%, ${c2} 135%)`;
}

function extractVideoMetadata(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const vid = document.createElement('video');
    vid.preload = 'metadata';
    vid.muted = true;
    vid.playsInline = true;
    let done = false;
    const finish = (duration, thumbnail) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve({ duration: Number.isFinite(duration) ? duration : 0, thumbnail: thumbnail || '' });
    };
    const timer = setTimeout(() => finish(vid.duration || 0, ''), 6000);
    vid.onloadedmetadata = () => {
      vid.currentTime = Math.min(1.0, (vid.duration || 1) * 0.15);
    };
    vid.onseeked = () => {
      try {
        const canvas = document.createElement('canvas');
        const maxW = 480;
        const ratio = (vid.videoWidth && vid.videoHeight) ? (vid.videoHeight / vid.videoWidth) : (9 / 16);
        canvas.width = maxW;
        canvas.height = Math.round(maxW * ratio);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
        finish(vid.duration, canvas.toDataURL('image/jpeg', 0.72));
      } catch {
        finish(vid.duration, '');
      }
    };
    vid.onerror = () => finish(0, '');
    vid.src = url;
  });
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error('Gagal membaca file'));
    reader.readAsDataURL(file);
  });
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function showStatusAlert(msg, kind = 'error') {
  const box = document.getElementById('statusAlert');
  const txt = document.getElementById('statusAlertText');
  if (!box || !txt) return;
  txt.textContent = msg;
  box.className = 'glass rounded-2xl p-3.5 flex items-start justify-between gap-3 border ' + (
    kind === 'success' ? 'border-brand-lime/35 bg-brand-lime/10'
      : kind === 'info' ? 'border-brand-cyan/35 bg-brand-cyan/10'
      : 'border-rose-500/35 bg-rose-500/10'
  );
  txt.className = 'text-xs sm:text-sm leading-relaxed break-words ' + (
    kind === 'success' ? 'text-brand-lime' : kind === 'info' ? 'text-sky-100' : 'text-rose-100'
  );
  box.classList.remove('hidden');
}

function hideStatusAlert() {
  const box = document.getElementById('statusAlert');
  if (box) box.classList.add('hidden');
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Koneksi timeout (>15 detik).');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function ghHeaders(withAuth = false) {
  const h = { 'Accept': 'application/vnd.github+json' };
  if (withAuth && ghConfig.token) h['Authorization'] = `Bearer ${ghConfig.token}`;
  return h;
}

function ghRepoPathLabel() {
  return ghConfig.owner ? `${ghConfig.owner}/${ghConfig.repo}/${ghConfig.path}` : `${ghConfig.repo}/${ghConfig.path}`;
}

function setSyncSpinning(spinning) {
  const btn = document.getElementById('btnSyncGh');
  if (btn) btn.classList.toggle('is-syncing', Boolean(spinning));
}

function updateGhUI() {
  document.getElementById('repoSubtitle').textContent = `Repo: ${ghRepoPathLabel()}`;
  const hint = document.getElementById('dropZoneHint');
  const dot = document.getElementById('ghStatusDot');
  const badge = document.getElementById('ghBadgeText');
  const banner = document.getElementById('setupBanner');

  if (!ghConfig.owner) {
    banner.classList.remove('hidden');
    dot.className = 'w-2 h-2 rounded-full bg-amber-400';
    badge.textContent = 'Atur GitHub';
    hint.innerHTML = `Atur Username GitHub untuk menyimpan &amp; mem-publish ke <code class="text-brand-lime/90">${escHtml(ghConfig.repo)}/${escHtml(ghConfig.path)}</code>.`;
  } else if (ghConfig.token) {
    banner.classList.add('hidden');
    dot.className = 'w-2 h-2 rounded-full bg-brand-lime shadow shadow-brand-lime/60';
    badge.textContent = 'Admin';
    hint.innerHTML = `Mode Admin aktif: upload langsung ke <code class="text-brand-lime/90">${escHtml(ghRepoPathLabel())}</code> &amp; tayang di <code class="text-brand-cyan">media.fixweb.id</code>.`;
  } else {
    banner.classList.add('hidden');
    dot.className = 'w-2 h-2 rounded-full bg-brand-cyan';
    badge.textContent = 'Publik';
    hint.innerHTML = `Mode Publik: menampilkan video dari <code class="text-brand-cyan">${escHtml(ghRepoPathLabel())}</code>.`;
  }
  const fm = document.getElementById('footerModeText');
  if (fm) {
    fm.innerHTML = isAdminMode
      ? 'Mode Admin &bull; <a href="?admin=0" class="text-brand-cyan underline underline-offset-2">Lihat sebagai Pengunjung</a>'
      : `${escHtml(ghConfig.owner || 'versibeta')}/${escHtml(ghConfig.repo || DEFAULT_GH_REPO)}`;
  }
}

async function testGitHubConnection(owner, repo, branch, path, token) {
  const diag = document.getElementById('ghDiagBox');
  diag.className = 'rounded-xl p-3 text-xs leading-relaxed border border-brand-cyan/30 bg-brand-cyan/10 text-sky-100';
  diag.textContent = 'Memeriksa koneksi ke GitHub...';
  diag.classList.remove('hidden');

  const headers = { 'Accept': 'application/vnd.github+json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    const repoRes = await fetchWithTimeout(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { headers }, 12000
    );
    if (!repoRes.ok) throw new Error(`Gagal mengakses repo (HTTP ${repoRes.status}).`);
    const repoData = await repoRes.json();
    const notes = [`Repo "${repoData.full_name}" ditemukan.`];
    const cleanPath = (path || DEFAULT_GH_PATH).replace(/^\/+|\/+$/g, '');
    const folderRes = await fetchWithTimeout(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(cleanPath)}?ref=${encodeURIComponent(branch || 'main')}&_=${Date.now()}`,
      { headers }, 12000
    );
    if (folderRes.ok) {
      const items = await folderRes.json();
      const vids = Array.isArray(items) ? items.filter(x => x.type === 'file' && VIDEO_EXT_RE.test(x.name)).length : 0;
      notes.push(`Folder "${cleanPath}" siap (${vids} video ditemukan).`);
    }
    diag.className = 'rounded-xl p-3 text-xs leading-relaxed border border-brand-lime/35 bg-brand-lime/10 text-brand-lime';
    diag.innerHTML = notes.map(n => `<div>• ${escHtml(n)}</div>`).join('');
  } catch (err) {
    diag.className = 'rounded-xl p-3 text-xs leading-relaxed border border-rose-500/35 bg-rose-500/10 text-rose-200';
    diag.textContent = `Tes gagal: ${err.message}`;
  }
}

const GH_CACHE_KEY = 'fw_vault_manifest_cache_v1';

async function loadFromStaticManifest() {
  const candidates = [
    `./manifest.json?_=${Date.now()}`,
    `${getSiteBaseUrl()}/manifest.json?_=${Date.now()}`
  ];
  for (const url of candidates) {
    try {
      const res = await fetchWithTimeout(url, {}, 8000);
      if (!res.ok) continue;
      const data = await res.json();
      if (data && Array.isArray(data.videos)) return data;
    } catch {}
  }
  return null;
}

function applyManifestData(data) {
  ghShareSet = new Set();
  ghCoverMap = {};
  githubVideos = (data.videos || []).map((v, idx) => {
    const slug = v.slug || slugFromFilename(v.filename || '');
    if (v.hasOgShare) ghShareSet.add(slug);
    if (v.coverUrl) ghCoverMap[slug] = v.coverUrl;
    return {
      ...v,
      slug,
      sourceType: 'github',
      thumbFit: v.thumbFit || 'center',
      order: typeof v.order === 'number' ? v.order : idx
    };
  });
  safeStorage.set(GH_CACHE_KEY, data);
  rebuildVideoList();
}

async function syncFromGitHub(silent = false) {
  if (isSyncing) return;
  isSyncing = true;
  setSyncSpinning(true);

  try {
    if (!ghConfig.token) {
      const manifest = await loadFromStaticManifest();
      if (manifest) {
        hideStatusAlert();
        applyManifestData(manifest);
        if (!silent) showToast(`Berhasil memuat ${githubVideos.length} video.`, 'success');
        return;
      }
    }
    if (!ghConfig.owner) {
      const cached = safeStorage.get(GH_CACHE_KEY, null);
      if (cached && Array.isArray(cached.videos)) applyManifestData(cached);
      return;
    }

    const encPath = encodePath(ghConfig.path);
    const listUrl = `https://api.github.com/repos/${encodeURIComponent(ghConfig.owner)}/${encodeURIComponent(ghConfig.repo)}/contents/${encPath}?ref=${encodeURIComponent(ghConfig.branch)}&_=${Date.now()}`;
    const res = await fetchWithTimeout(listUrl, { headers: ghHeaders(Boolean(ghConfig.token)) }, 15000);
    if (!res.ok) throw new Error(`GitHub API error (${res.status})`);
    const items = await res.json();
    if (!Array.isArray(items)) return;

    hideStatusAlert();
    ghShareSet = new Set();
    ghCoverMap = {};
    const IMG_EXT_RE = /\.(jpe?g|png|webp)$/i;
    const base = getSiteBaseUrl();

    items.filter(x => x.type === 'file' && IMG_EXT_RE.test(x.name)).forEach(img => {
      ghCoverMap[slugFromFilename(img.name)] = img.download_url || `${base}/${ghConfig.path}/${encodeURIComponent(img.name)}`;
    });

    await Promise.all([
      (async () => {
        try {
          const cRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(ghConfig.owner)}/${encodeURIComponent(ghConfig.repo)}/contents/covers?ref=${encodeURIComponent(ghConfig.branch)}&_=${Date.now()}`, { headers: ghHeaders(Boolean(ghConfig.token)) }, 8000);
          if (cRes.ok) {
            const cItems = await cRes.json();
            if (Array.isArray(cItems)) {
              cItems.filter(x => x.type === 'file' && IMG_EXT_RE.test(x.name)).forEach(img => {
                ghCoverMap[slugFromFilename(img.name)] = `${base}/covers/${encodeURIComponent(img.name)}`;
              });
            }
          }
        } catch {}
      })(),
      (async () => {
        try {
          const sRes = await fetchWithTimeout(`https://api.github.com/repos/${encodeURIComponent(ghConfig.owner)}/${encodeURIComponent(ghConfig.repo)}/contents/share?ref=${encodeURIComponent(ghConfig.branch)}&_=${Date.now()}`, { headers: ghHeaders(Boolean(ghConfig.token)) }, 8000);
          if (sRes.ok) {
            const sItems = await sRes.json();
            if (Array.isArray(sItems)) {
              sItems.filter(x => x.type === 'file' && /\.html$/i.test(x.name)).forEach(f => {
                ghShareSet.add(f.name.replace(/\.html$/i, ''));
              });
            }
          }
        } catch {}
      })()
    ]);

    const videoFiles = items.filter(x => x.type === 'file' && VIDEO_EXT_RE.test(x.name));
    githubVideos = videoFiles.map((f, idx) => {
      const m = ghMetaMap[f.name] || {};
      const slug = slugFromFilename(f.name);
      return {
        id: 'gh:' + f.name,
        filename: f.name,
        slug,
        repoPath: f.path,
        sha: f.sha,
        title: m.title || cleanTitleFromFilename(f.name),
        description: m.description || '',
        category: m.category || 'Konten',
        duration: m.duration || 0,
        size: f.size || 0,
        thumbnail: m.thumbnail || ghCoverMap[slug] || '',
        hasOgShare: ghShareSet.has(slug),
        thumbFit: m.thumbFit || 'smart',
        favorite: Boolean(m.favorite),
        createdAt: m.createdAt || Date.now() - idx * 1000,
        order: typeof m.order === 'number' ? m.order : idx,
        sourceType: 'github',
        url: f.download_url || `https://raw.githubusercontent.com/${ghConfig.owner}/${ghConfig.repo}/${ghConfig.branch}/${ghConfig.path}/${encodeURIComponent(f.name)}`
      };
    });

    rebuildVideoList();
    if (!silent) showToast(`Berhasil sinkron ${githubVideos.length} video.`, 'success');
  } catch (err) {
    const manifest = await loadFromStaticManifest();
    if (manifest) {
      hideStatusAlert();
      applyManifestData(manifest);
      return;
    }
    const msg = `Gagal sinkron GitHub: ${err.message}`;
    if (!silent) showToast(msg, 'error');
    showStatusAlert(msg, 'error');
  } finally {
    isSyncing = false;
    setSyncSpinning(false);
  }
}

async function saveGitHubMetadata() {
  if (!ghConfig.owner || !ghConfig.token) return false;
  const fullPath = `${ghConfig.path}/${META_FILENAME}`;
  const url = `https://api.github.com/repos/${encodeURIComponent(ghConfig.owner)}/${encodeURIComponent(ghConfig.repo)}/contents/${encodePath(fullPath)}`;
  const body = { message: 'chore: update video library metadata', content: utf8ToBase64(JSON.stringify(ghMetaMap, null, 2)), branch: ghConfig.branch };
  if (ghMetaSha) body.sha = ghMetaSha;
  const res = await fetchWithTimeout(url, { method: 'PUT', headers: { ...ghHeaders(true), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 20000);
  if (res.ok) {
    const data = await res.json();
    if (data.content && data.content.sha) ghMetaSha = data.content.sha;
    return true;
  }
  return false;
}

async function uploadFileToGitHub(file, meta) {
  const safeName = sanitizeFilename(file.name);
  const fullPath = `${ghConfig.path}/${safeName}`;
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(ghConfig.owner)}/${encodeURIComponent(ghConfig.repo)}/contents/${encodePath(fullPath)}`;
  let existingSha = null;
  const checkRes = await fetchWithTimeout(`${apiUrl}?ref=${encodeURIComponent(ghConfig.branch)}&_=${Date.now()}`, { headers: ghHeaders(true) }, 12000);
  if (checkRes.ok) {
    const existing = await checkRes.json();
    existingSha = existing.sha || null;
  }
  const b64 = await fileToBase64(file);
  const body = { message: `upload(video): ${safeName}`, content: b64, branch: ghConfig.branch };
  if (existingSha) body.sha = existingSha;
  const putRes = await fetchWithTimeout(apiUrl, { method: 'PUT', headers: { ...ghHeaders(true), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 120000);
  if (!putRes.ok) throw new Error(`Upload GitHub gagal (HTTP ${putRes.status})`);
  ghMetaMap[safeName] = {
    title: cleanTitleFromFilename(file.name),
    description: '',
    category: 'Konten',
    duration: Math.round(meta.duration || 0),
    thumbnail: meta.thumbnail && meta.thumbnail.length < 45000 ? meta.thumbnail : '',
    favorite: false,
    createdAt: Date.now(),
    order: videos.length
  };
  try { await saveGitHubMetadata(); } catch {}
}

async function deleteFileFromGitHub(v) {
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(ghConfig.owner)}/${encodeURIComponent(ghConfig.repo)}/contents/${encodePath(v.repoPath)}`;
  const res = await fetchWithTimeout(apiUrl, {
    method: 'DELETE',
    headers: { ...ghHeaders(true), 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: `delete(video): ${v.filename}`, sha: v.sha, branch: ghConfig.branch })
  }, 20000);
  if (!res.ok) throw new Error(`Hapus GitHub gagal (${res.status})`);
}

function rebuildVideoList() {
  videos = [...githubVideos, ...localVideos];
  refreshAll();
}

function getFilteredVideos() {
  const q = searchQuery.trim().toLowerCase();
  const list = videos.filter(v => {
    if (activeCategory === 'Favorit' && !v.favorite) return false;
    if (activeCategory !== 'Semua' && activeCategory !== 'Favorit' && v.category !== activeCategory) return false;
    if (q && !`${v.title} ${v.filename || ''} ${v.description || ''} ${v.category || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
  switch (sortMode) {
    case 'manual': list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); break;
    case 'newest': list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)); break;
    case 'oldest': list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)); break;
    case 'title': list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'id')); break;
    case 'size': list.sort((a, b) => (b.size || 0) - (a.size || 0)); break;
    case 'duration': list.sort((a, b) => (b.duration || 0) - (a.duration || 0)); break;
  }
  return list;
}

function renderStats() {
  document.getElementById('statCount').textContent = videos.length;
  document.getElementById('statGithub').textContent = githubVideos.length;
  const totalSize = videos.reduce((s, v) => s + (v.size || 0), 0);
  document.getElementById('statSize').textContent = totalSize > 0 ? formatBytes(totalSize) : '0 MB';
  document.getElementById('statFav').textContent = videos.filter(v => v.favorite).length;
  const clearBtn = document.getElementById('btnClearLocal');
  const hasLocal = localVideos.length > 0;
  clearBtn.classList.toggle('hidden', !hasLocal);
  clearBtn.classList.toggle('inline-flex', hasLocal);
}

function renderCategories() {
  const bar = document.getElementById('categoryBar');
  bar.innerHTML = CATEGORIES.map(cat => {
    const isActive = activeCategory === cat;
    const count = cat === 'Semua' ? videos.length : cat === 'Favorit' ? videos.filter(v => v.favorite).length : videos.filter(v => v.category === cat).length;
    return `<button data-cat="${escHtml(cat)}" class="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition ${isActive ? 'bg-brand-cyan text-navy-950 border-brand-cyan font-semibold' : 'bg-white/5 text-slate-300 border-white/10'}">${escHtml(cat)} <span>${count}</span></button>`;
  }).join('');
  bar.querySelectorAll('button[data-cat]').forEach(btn => {
    btn.addEventListener('click', () => { activeCategory = btn.dataset.cat; renderCategories(); renderLibrary(); });
  });
}

function getThumbAspectClass(forList = false) {
  if (thumbRatio.startsWith('9/16')) return forList ? 'w-16 sm:w-20 aspect-[9/16]' : 'aspect-[9/16]';
  if (thumbRatio.startsWith('4/5')) return forList ? 'w-20 sm:w-24 aspect-[4/5]' : 'aspect-[4/5]';
  return forList ? 'w-28 sm:w-36 aspect-video' : 'aspect-video';
}

function renderThumbMedia(v, hoverZoom = true) {
  if (!v.thumbnail) return '<div class="w-full h-full flex items-center justify-center"><i data-lucide="film" class="w-8 h-8 text-white/30"></i></div>';
  const zoomCls = hoverZoom ? 'group-hover:scale-105 transition duration-300' : '';
  return `<img src="${v.thumbnail}" alt="${escHtml(v.title)}" class="w-full h-full object-cover ${zoomCls}" loading="lazy" />`;
}

function renderLibrary() {
  const list = getFilteredVideos();
  const container = document.getElementById('libraryContainer');
  const empty = document.getElementById('emptyState');
  if (list.length === 0) {
    container.innerHTML = '';
    container.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }
  container.classList.remove('hidden');
  empty.classList.add('hidden');
  container.className = viewMode === 'grid' ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-5' : 'flex flex-col gap-2.5';
  container.innerHTML = list.map(v => `
    <article data-id="${escHtml(v.id)}" class="glass-card rounded-xl p-3 flex items-center gap-3 group">
      <div data-action="play" data-id="${escHtml(v.id)}" class="relative ${getThumbAspectClass(viewMode !== 'grid')} rounded-lg overflow-hidden bg-navy-950 shrink-0 cursor-pointer" style="background:${makeGradientThumb(v.title)}">
        ${renderThumbMedia(v, false)}
        <span class="absolute bottom-1 right-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-black/75 text-white">${formatDuration(v.duration)}</span>
      </div>
      <div class="min-w-0 flex-1">
        <h3 data-action="play" data-id="${escHtml(v.id)}" class="text-sm font-semibold text-white truncate cursor-pointer hover:text-brand-cyan">${escHtml(v.title)}</h3>
        <p class="text-[11px] text-slate-400 mt-0.5">${formatBytes(v.size)} &bull; ${formatDate(v.createdAt)}</p>
      </div>
      <button data-action="share" data-id="${escHtml(v.id)}" class="px-2.5 py-1.5 rounded-lg bg-brand-cyan/15 text-brand-cyan text-xs font-semibold">Share</button>
    </article>
  `).join('');
  container.querySelectorAll('[data-action]').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (el.dataset.action === 'play') openPlayer(el.dataset.id);
      if (el.dataset.action === 'share') openShareModal(el.dataset.id);
    });
  });
  lucide.createIcons({ nodes: [container] });
}

function refreshAll() { updateGhUI(); renderStats(); renderCategories(); renderLibrary(); }

const shareModal = document.getElementById('shareModal');
function openShareModal(id) {
  const v = videos.find(x => x.id === id);
  if (!v) return;
  currentShareId = id;
  const info = buildShareInfo(v);
  document.getElementById('shareVideoTitle').textContent = v.title;
  document.getElementById('sharePageUrl').value = info.url;
  document.getElementById('shareRawUrl').value = v.url || '';
  shareModal.classList.remove('hidden');
  shareModal.classList.add('flex');
}

const mainVideo = document.getElementById('mainVideo');
const playerModal = document.getElementById('playerModal');
function openPlayer(id) {
  const v = videos.find(x => x.id === id);
  if (!v) return;
  currentPlayingId = id;
  document.getElementById('playerTitle').textContent = v.title;
  document.getElementById('playerCategory').textContent = v.category || 'Konten';
  mainVideo.src = getVideoSrc(v);
  playerModal.classList.remove('hidden');
  playerModal.classList.add('flex');
  mainVideo.play().catch(() => {});
}
function closePlayer() {
  mainVideo.pause();
  mainVideo.removeAttribute('src');
  currentPlayingId = null;
  playerModal.classList.add('hidden');
  playerModal.classList.remove('flex');
}

document.getElementById('btnClosePlayer').addEventListener('click', closePlayer);
document.getElementById('btnCloseShare').addEventListener('click', () => { shareModal.classList.add('hidden'); shareModal.classList.remove('flex'); });
document.getElementById('btnCopyPageUrl').addEventListener('click', () => navigator.clipboard?.writeText(document.getElementById('sharePageUrl').value));
document.getElementById('btnCopyRawUrl').addEventListener('click', () => navigator.clipboard?.writeText(document.getElementById('shareRawUrl').value));

const githubModal = document.getElementById('githubModal');
function openGithubModal() {
  document.getElementById('ghOwner').value = ghConfig.owner;
  document.getElementById('ghRepo').value = ghConfig.repo;
  document.getElementById('ghBranch').value = ghConfig.branch;
  document.getElementById('ghPath').value = ghConfig.path;
  document.getElementById('ghToken').value = ghConfig.token;
  githubModal.classList.remove('hidden');
  githubModal.classList.add('flex');
}
document.getElementById('btnOpenGithub').addEventListener('click', openGithubModal);
document.getElementById('btnBannerSetup').addEventListener('click', openGithubModal);
document.getElementById('btnEmptyGithub').addEventListener('click', openGithubModal);
document.getElementById('btnCloseGithub').addEventListener('click', () => { githubModal.classList.add('hidden'); githubModal.classList.remove('flex'); });
document.getElementById('btnCancelGithub').addEventListener('click', () => { githubModal.classList.add('hidden'); githubModal.classList.remove('flex'); });
document.getElementById('btnTestGh').addEventListener('click', () => testGitHubConnection(
  document.getElementById('ghOwner').value.trim(),
  document.getElementById('ghRepo').value.trim() || DEFAULT_GH_REPO,
  document.getElementById('ghBranch').value.trim() || DEFAULT_GH_BRANCH,
  document.getElementById('ghPath').value.trim() || DEFAULT_GH_PATH,
  document.getElementById('ghToken').value.trim()
));
document.getElementById('githubForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  ghConfig.owner = document.getElementById('ghOwner').value.trim();
  ghConfig.repo = document.getElementById('ghRepo').value.trim() || DEFAULT_GH_REPO;
  ghConfig.branch = document.getElementById('ghBranch').value.trim() || DEFAULT_GH_BRANCH;
  ghConfig.path = (document.getElementById('ghPath').value.trim() || DEFAULT_GH_PATH).replace(/^\/+|\/+$/g, '');
  ghConfig.token = document.getElementById('ghToken').value.trim();
  safeStorage.set('fw_vault_gh', ghConfig);
  githubModal.classList.add('hidden');
  githubModal.classList.remove('flex');
  updateGhUI();
  await syncFromGitHub(false);
});

document.getElementById('btnSyncGh').addEventListener('click', () => syncFromGitHub(false));
document.getElementById('searchInput').addEventListener('input', (e) => { searchQuery = e.target.value; renderLibrary(); });
document.getElementById('sortSelect').addEventListener('change', (e) => { sortMode = e.target.value; renderLibrary(); });
document.getElementById('btnViewGrid').addEventListener('click', () => { viewMode = 'grid'; renderLibrary(); });
document.getElementById('btnViewList').addEventListener('click', () => { viewMode = 'list'; renderLibrary(); });

(async function init() {
  lucide.createIcons();
  updateGhUI();
  await openDB();
  localVideos = await dbGetAll();
  rebuildVideoList();
  if (ghConfig.owner) await syncFromGitHub(true);
})();
