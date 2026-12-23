/* PWA 小說閱讀 — 獨立版（資料存本機 IndexedDB，無跨裝置同步） */
'use strict';

/* ============ 純函式（可獨立測試） ============ */

var HEADING_RE = /^\s*(第\s*[0-9零一二三四五六七八九十百千萬万兩两]+\s*[章回節节卷部篇集話话].{0,50}|序章|序言|楔子|引子|尾聲|尾声|後記|后记|終章|终章|番外.{0,40}|Chapter\s+\d+.{0,50})\s*$/i;

function splitChapters(text) {
  var normalized = String(text || '').replace(/\r\n?/g, '\n').replace(/ /g, ' ');
  var lines = normalized.split('\n');
  var chapters = [];
  var current = null;
  var preamble = [];

  function pushCurrent() {
    if (current) {
      current.content = current.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
      delete current.lines;
      chapters.push(current);
      current = null;
    }
  }

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var trimmed = line.trim();
    if (trimmed && trimmed.length <= 60 && HEADING_RE.test(trimmed)) {
      pushCurrent();
      current = { title: trimmed, lines: [] };
    } else if (current) {
      current.lines.push(line);
    } else {
      preamble.push(line);
    }
  }
  pushCurrent();

  var preText = preamble.join('\n').trim();
  if (chapters.length >= 2) {
    if (preText.length > 200) chapters.unshift({ title: '前言', content: preText });
    // 移除完全空白的章節（保留至少一章）
    var nonEmpty = chapters.filter(function (c) { return c.content.length > 0; });
    return nonEmpty.length ? nonEmpty : chapters;
  }

  // 找不到章節標題：依段落切成約 8000 字的部分
  var full = normalized.trim();
  if (!full) return [];
  var paras = full.split(/\n\s*\n|\n/).map(function (p) { return p.trim(); }).filter(Boolean);
  var parts = [];
  var buf = [];
  var len = 0;
  paras.forEach(function (p) {
    buf.push(p); len += p.length;
    if (len >= 8000) { parts.push(buf.join('\n\n')); buf = []; len = 0; }
  });
  if (buf.length) parts.push(buf.join('\n\n'));
  return parts.map(function (content, idx) {
    return { title: parts.length > 1 ? '第' + (idx + 1) + '部分' : '全文', content: content };
  });
}

function progressPercent(book) {
  if (!book || !book.chapterCount) return 0;
  var p = book.progress || {};
  var chapter = Math.min(p.chapter || 0, book.chapterCount - 1);
  var frac = typeof p.frac === 'number' ? p.frac : 0;
  return Math.min(100, Math.round(((chapter + frac) / book.chapterCount) * 100));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { splitChapters: splitChapters, progressPercent: progressPercent, HEADING_RE: HEADING_RE };
}

/* ============ 以下為瀏覽器程式 ============ */
if (typeof document !== 'undefined') (function () {

var $ = function (sel) { return document.querySelector(sel); };
var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

function toast(msg) {
  var el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(function () { el.classList.remove('show'); }, 2600);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 9); }

/* ---------- IndexedDB ---------- */
var DB_NAME = 'novel-reader-pwa';
var dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise(function (resolve, reject) {
    var req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('chapters')) {
        var ch = db.createObjectStore('chapters', { keyPath: 'id' });
        ch.createIndex('bookId', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains('bookmarks')) db.createObjectStore('bookmarks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('tracking')) db.createObjectStore('tracking', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('fonts')) db.createObjectStore('fonts', { keyPath: 'name' });
      if (!db.objectStoreNames.contains('_deleted')) db.createObjectStore('_deleted', { keyPath: 'id' });
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
  return dbPromise;
}
function idb(store, mode, fn) {
  return openDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(store, mode);
      var req = fn(tx.objectStore(store));
      tx.oncomplete = function () {
        resolve(req && req.result);
        if (mode === 'readwrite' && !window.__cloudApplying && window.ReaderCloud) {
          window.ReaderCloud.scheduleSync();
        }
      };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
    });
  });
}
var dbGetAll = function (s) { return idb(s, 'readonly', function (st) { return st.getAll(); }); };
var dbGet = function (s, k) { return idb(s, 'readonly', function (st) { return st.get(k); }); };
var dbPut = function (s, v) {
  return idb(s, 'readwrite', function (st) { return st.put(v); }).then(function (result) {
    if (s === '_deleted' || s === 'fonts' || window.__cloudApplying) return result;
    var key = v.id != null ? v.id : v.key;
    return dbDeleteRaw('_deleted', s + ':' + String(key)).then(function () { return result; });
  });
};
var dbDeleteRaw = function (s, k) { return idb(s, 'readwrite', function (st) { return st.delete(k); }); };
var dbDelete = function (s, k) {
  return dbDeleteRaw(s, k).then(function () {
    if (s === '_deleted' || s === 'fonts') return;
    return dbPut('_deleted', { id: s + ':' + String(k), store: s, key: String(k), deletedAt: Date.now() });
  });
};
var dbClear = function (s) {
  if (s === '_deleted' || s === 'fonts') return idb(s, 'readwrite', function (st) { return st.clear(); });
  return dbGetAll(s).then(function (rows) {
    return Promise.all(rows.map(function (row) {
      var key = row.id != null ? row.id : row.key;
      return dbPut('_deleted', { id: s + ':' + String(key), store: s, key: String(key), deletedAt: Date.now() });
    }));
  }).then(function () { return idb(s, 'readwrite', function (st) { return st.clear(); }); });
};
function dbChapters(bookId) {
  return openDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction('chapters', 'readonly');
      var req = tx.objectStore('chapters').index('bookId').getAll(bookId);
      req.onsuccess = function () {
        resolve(req.result.sort(function (a, b) { return a.index - b.index; }));
      };
      req.onerror = function () { reject(req.error); };
    });
  });
}
function dbPutMany(store, values) {
  return openDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(store, 'readwrite');
      var st = tx.objectStore(store);
      values.forEach(function (v) { st.put(v); });
      tx.oncomplete = function () {
        if (window.__cloudApplying || store === '_deleted' || store === 'fonts') { resolve(); return; }
        Promise.all(values.map(function (v) {
          var key = v.id != null ? v.id : v.key;
          return dbDeleteRaw('_deleted', store + ':' + String(key));
        })).then(resolve, reject);
      };
      tx.onerror = function () { reject(tx.error); };
    });
  });
}

// 提供給獨立 Firebase 模組使用；不改變原有 IndexedDB 結構。
window.NovelReaderDB = {
  getAll: dbGetAll,
  putMany: dbPutMany,
  deleteRecord: dbDeleteRaw,
  refresh: function () {
    return Promise.all([renderShelf(), renderTracking(), renderBookmarks()]);
  }
};

/* ---------- 設定 ---------- */
var THEMES = {
  paper: { label: '紙色', bg: '#f6efe3', text: '#2b2118' },
  white: { label: '純白', bg: '#ffffff', text: '#1a1a1a' },
  eye:   { label: '護眼', bg: '#e3efdc', text: '#24301f' },
  night: { label: '夜間', bg: '#17181c', text: '#d8d5cc' }
};
var FONT_STACKS = {
  ming: { label: '明體', stack: '"Songti TC","PMingLiU","MingLiU","Noto Serif TC",serif' },
  hei:  { label: '黑體', stack: '"PingFang TC","Microsoft JhengHei","Noto Sans TC",sans-serif' },
  kai:  { label: '楷體', stack: '"Kaiti TC","DFKai-SB","KaiTi","BiauKai",serif' },
  yuan: { label: '圓體', stack: '"Yuanti TC","Microsoft YaHei UI","Noto Sans TC",sans-serif' }
};
var settings = {
  theme: 'paper', fontFamily: 'ming', fontSize: 19, lineHeight: 1.9,
  letterSpacing: 0, s2t: false, vertical: false, paged: true
};
function loadSettings() {
  return dbGet('settings', 'reader').then(function (row) {
    if (row && row.value) Object.assign(settings, row.value);
    applyTheme();
  });
}
function saveSettings() {
  return dbPut('settings', { key: 'reader', value: settings, updatedAt: Date.now() });
}
function applyTheme() {
  var t = THEMES[settings.theme] || THEMES.paper;
  document.documentElement.style.setProperty('--reader-bg', t.bg);
  document.documentElement.style.setProperty('--reader-text', t.text);
}
function fontStack() {
  if (settings.fontFamily && settings.fontFamily.indexOf('custom:') === 0) {
    return '"' + customFontFamily(settings.fontFamily.slice(7)) + '",' + FONT_STACKS.ming.stack;
  }
  return (FONT_STACKS[settings.fontFamily] || FONT_STACKS.ming).stack;
}
function customFontFamily(name) { return 'CustomFont-' + name.replace(/[^\w一-鿿-]/g, '_'); }
function maybeConvert(text) {
  return settings.s2t && window.S2T ? window.S2T.convert(text) : text;
}

/* ---------- 自訂字體 ---------- */
var loadedFonts = {};
function loadCustomFont(record) {
  var family = customFontFamily(record.name);
  if (loadedFonts[family]) return Promise.resolve(family);
  var face = new FontFace(family, record.data);
  return face.load().then(function (loaded) {
    document.fonts.add(loaded);
    loadedFonts[family] = true;
    return family;
  });
}
function loadAllCustomFonts() {
  return dbGetAll('fonts').then(function (fonts) {
    return Promise.all(fonts.map(function (f) { return loadCustomFont(f).catch(function () {}); }))
      .then(function () { return fonts; });
  });
}

/* ---------- 分頁切換 ---------- */
function switchTab(tab) {
  $$('.tabs button').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === tab); });
  $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + tab); });
  if (tab === 'shelf') renderShelf();
  if (tab === 'tracking') renderTracking();
  if (tab === 'bookmarks') renderBookmarks();
  if (tab === 'settings') { renderSettingsForm($('#settings-form')); updateStorageInfo(); }
}
$$('.tabs button').forEach(function (b) {
  b.addEventListener('click', function () { switchTab(b.dataset.tab); });
});

/* ---------- 書架 ---------- */
var booksCache = [];
function renderShelf() {
  return dbGetAll('books').then(function (books) {
    booksCache = books.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    var q = ($('#shelf-search').value || '').trim().toLowerCase();
    var list = booksCache.filter(function (b) {
      return !q || b.title.toLowerCase().indexOf(q) !== -1 ||
        (b.author || '').toLowerCase().indexOf(q) !== -1;
    });
    $('#shelf-empty').style.display = booksCache.length ? 'none' : '';

    var cont = booksCache.filter(function (b) { return b.progress; })[0];
    $('#continue-box').innerHTML = cont ?
      '<div class="continue-card"><div class="grow"><div class="muted">繼續閱讀</div>' +
      '<div class="book-title">' + esc(cont.title) + '</div>' +
      '<div class="muted">第 ' + ((cont.progress.chapter || 0) + 1) + ' / ' + cont.chapterCount +
      ' 章・' + progressPercent(cont) + '%</div></div>' +
      '<button class="primary" data-open="' + cont.id + '">繼續閱讀</button></div>' : '';

    $('#shelf-list').innerHTML = list.map(function (b) {
      return '<article class="book-card">' +
        '<div class="book-cover">' + esc(b.title.slice(0, 14)) + '</div>' +
        '<div class="book-title">' + esc(b.title) + '</div>' +
        '<div class="muted">' + esc(b.author || '未知作者') + '・共 ' + b.chapterCount + ' 章</div>' +
        '<div class="progress-bar"><i style="width:' + progressPercent(b) + '%"></i></div>' +
        '<div class="muted">已讀 ' + progressPercent(b) + '%</div>' +
        '<div class="card-actions">' +
        '<button class="primary" data-open="' + b.id + '">' + (b.progress ? '繼續閱讀' : '開始閱讀') + '</button>' +
        '<button class="danger" data-delete="' + b.id + '">刪除</button>' +
        '</div></article>';
    }).join('');

    $$('#view-shelf [data-open]').forEach(function (btn) {
      btn.addEventListener('click', function () { openBook(btn.dataset.open); });
    });
    $$('#view-shelf [data-delete]').forEach(function (btn) {
      btn.addEventListener('click', function () { deleteBook(btn.dataset.delete); });
    });
  });
}
$('#shelf-search').addEventListener('input', renderShelf);

function deleteBook(id) {
  var book = booksCache.filter(function (b) { return b.id === id; })[0];
  if (!confirm('確定刪除《' + (book ? book.title : '') + '》？書籍與章節會從這台裝置移除。')) return;
  dbChapters(id).then(function (chs) {
    return Promise.all(chs.map(function (c) { return dbDelete('chapters', c.id); }));
  }).then(function () { return dbGetAll('bookmarks'); })
    .then(function (marks) {
      return Promise.all(marks.filter(function (m) { return m.bookId === id; })
        .map(function (m) { return dbDelete('bookmarks', m.id); }));
    })
    .then(function () { return dbDelete('books', id); })
    .then(function () { toast('已刪除'); renderShelf(); });
}

function addBook(title, author, chapters) {
  var id = uid();
  var book = {
    id: id, title: title || '未命名小說', author: author || '',
    chapterCount: chapters.length, progress: null,
    createdAt: Date.now(), updatedAt: Date.now()
  };
  var rows = chapters.map(function (c, i) {
    return { id: id + ':' + i, bookId: id, index: i, title: c.title, content: c.content };
  });
  return dbPut('books', book).then(function () { return dbPutMany('chapters', rows); })
    .then(function () { return book; });
}

/* ---------- 匯入：TXT 解碼 ---------- */
function decodeTextBuffer(buf) {
  var bytes = new Uint8Array(buf);
  if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return new TextDecoder('utf-8').decode(buf);
  }
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf);
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (e) { /* 不是 UTF-8，試 Big5 / GB18030 */ }
  var candidates = ['big5', 'gb18030'].map(function (enc) {
    try {
      var text = new TextDecoder(enc).decode(buf);
      var bad = (text.match(/�/g) || []).length;
      return { text: text, bad: bad };
    } catch (err) { return null; }
  }).filter(Boolean);
  if (!candidates.length) return new TextDecoder('utf-8').decode(buf);
  candidates.sort(function (a, b) { return a.bad - b.bad; });
  return candidates[0].text;
}

/* ---------- 匯入：EPUB（ZIP + OPF 解析） ---------- */
function unzipEntries(buf) {
  var view = new DataView(buf);
  var bytes = new Uint8Array(buf);
  // 找 End of Central Directory
  var eocd = -1;
  for (var i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65536; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 EPUB／ZIP 檔案');
  var count = view.getUint16(eocd + 10, true);
  var cdOffset = view.getUint32(eocd + 16, true);
  var entries = {};
  var pos = cdOffset;
  var decoder = new TextDecoder('utf-8');
  for (var n = 0; n < count; n++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    var method = view.getUint16(pos + 10, true);
    var compSize = view.getUint32(pos + 20, true);
    var nameLen = view.getUint16(pos + 28, true);
    var extraLen = view.getUint16(pos + 30, true);
    var commentLen = view.getUint16(pos + 32, true);
    var localOffset = view.getUint32(pos + 42, true);
    var name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    entries[name] = { method: method, compSize: compSize, localOffset: localOffset };
    pos += 46 + nameLen + extraLen + commentLen;
  }
  function readEntry(name) {
    var e = entries[name];
    if (!e) return Promise.reject(new Error('EPUB 內找不到檔案：' + name));
    var p = e.localOffset;
    var nLen = view.getUint16(p + 26, true);
    var eLen = view.getUint16(p + 28, true);
    var start = p + 30 + nLen + eLen;
    var data = bytes.subarray(start, start + e.compSize);
    if (e.method === 0) return Promise.resolve(data.slice().buffer);
    if (e.method === 8) {
      if (typeof DecompressionStream === 'undefined') {
        return Promise.reject(new Error('此瀏覽器不支援 EPUB 解壓縮（DecompressionStream）'));
      }
      var stream = new Blob([data]).stream()
        .pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(stream).arrayBuffer();
    }
    return Promise.reject(new Error('EPUB 使用了不支援的壓縮方式（method ' + e.method + '）'));
  }
  return { names: Object.keys(entries), readEntry: readEntry };
}

function resolvePath(baseDir, href) {
  href = decodeURIComponent(href.split('#')[0]);
  var parts = (baseDir ? baseDir.split('/') : []).concat(href.split('/'));
  var out = [];
  parts.forEach(function (p) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  });
  return out.join('/');
}

function htmlToText(html) {
  var doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style').forEach(function (el) { el.remove(); });
  var blocks = doc.querySelectorAll('h1,h2,h3,h4,p,li,blockquote');
  var lines = [];
  if (blocks.length) {
    blocks.forEach(function (el) {
      var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t) lines.push(t);
    });
  }
  if (!lines.length) {
    var t = (doc.body ? doc.body.textContent : '').replace(/[ \t]+/g, ' ').trim();
    if (t) lines = t.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
  }
  return lines.join('\n\n');
}

function parseEpub(buf) {
  var zip = unzipEntries(buf);
  var decoder = new TextDecoder('utf-8');
  return zip.readEntry('META-INF/container.xml').then(function (data) {
    var container = decoder.decode(data);
    var m = container.match(/full-path="([^"]+)"/);
    if (!m) throw new Error('EPUB 缺少 OPF 路徑資訊');
    var opfPath = m[1];
    var opfDir = opfPath.indexOf('/') !== -1 ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
    return zip.readEntry(opfPath).then(function (opfData) {
      var opf = new DOMParser().parseFromString(decoder.decode(opfData), 'text/xml');
      var titleEl = opf.getElementsByTagName('dc:title')[0] ||
        opf.getElementsByTagName('title')[0];
      var creatorEl = opf.getElementsByTagName('dc:creator')[0] ||
        opf.getElementsByTagName('creator')[0];
      var manifest = {};
      Array.prototype.forEach.call(opf.getElementsByTagName('item'), function (item) {
        manifest[item.getAttribute('id')] = item.getAttribute('href');
      });
      var spine = Array.prototype.map.call(opf.getElementsByTagName('itemref'), function (ref) {
        return manifest[ref.getAttribute('idref')];
      }).filter(Boolean);
      if (!spine.length) throw new Error('EPUB 沒有可讀的章節（spine 為空）');
      var chapters = [];
      var chain = Promise.resolve();
      spine.forEach(function (href) {
        chain = chain.then(function () {
          return zip.readEntry(resolvePath(opfDir, href)).then(function (data) {
            var text = htmlToText(decoder.decode(data));
            if (!text.trim()) return;
            var firstLine = text.split('\n')[0].trim();
            var title = firstLine.length <= 60 ? firstLine : '第' + (chapters.length + 1) + '章';
            var content = firstLine.length <= 60
              ? text.slice(text.indexOf('\n') + 1).trim() : text;
            chapters.push({ title: title, content: content || text });
          }).catch(function () { /* 跳過讀不到的章節檔 */ });
        });
      });
      return chain.then(function () {
        if (!chapters.length) throw new Error('EPUB 內沒有擷取到任何文字內容');
        return {
          title: titleEl ? titleEl.textContent.trim() : '',
          author: creatorEl ? creatorEl.textContent.trim() : '',
          chapters: chapters
        };
      });
    });
  });
}

/* ---------- 匯入對話框 ---------- */
var importDialog = $('#import-dialog');
$('#btn-import').addEventListener('click', function () {
  $('#import-status').textContent = '';
  importDialog.showModal();
});
$('#import-confirm').addEventListener('click', function (ev) {
  ev.preventDefault();
  var status = $('#import-status');
  var file = $('#import-file').files[0];
  var pasteText = $('#paste-text').value.trim();
  status.textContent = '匯入中…';

  var work;
  if (file) {
    var baseName = file.name.replace(/\.(txt|epub)$/i, '');
    if (/\.epub$/i.test(file.name)) {
      work = file.arrayBuffer().then(parseEpub).then(function (book) {
        return addBook(book.title || baseName, book.author, book.chapters);
      });
    } else {
      work = file.arrayBuffer().then(function (buf) {
        var chapters = splitChapters(decodeTextBuffer(buf));
        if (!chapters.length) throw new Error('檔案裡沒有可讀的文字');
        return addBook(baseName, '', chapters);
      });
    }
  } else if (pasteText) {
    var chapters = splitChapters(pasteText);
    if (!chapters.length) { status.textContent = '貼上的文字是空的'; return; }
    work = addBook($('#paste-title').value.trim() || '未命名小說',
      $('#paste-author').value.trim(), chapters);
  } else {
    status.textContent = '請選擇檔案或貼上文字';
    return;
  }

  work.then(function (book) {
    importDialog.close();
    $('#import-file').value = '';
    $('#paste-text').value = '';
    toast('已匯入《' + book.title + '》，共 ' + book.chapterCount + ' 章');
    renderShelf();
  }).catch(function (err) {
    status.textContent = '匯入失敗：' + (err && err.message ? err.message : err);
  });
});

/* ---------- 追書 ---------- */
var trackingCache = [];
function renderTracking() {
  return dbGetAll('tracking').then(function (rows) {
    trackingCache = rows.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    var q = ($('#tracking-search').value || '').trim().toLowerCase();
    var f = $('#tracking-filter').value;
    var list = trackingCache.filter(function (t) {
      if (f && t.status !== f) return false;
      if (!q) return true;
      return [t.title, t.author, t.platform].join(' ').toLowerCase().indexOf(q) !== -1;
    });
    $('#tracking-empty').style.display = trackingCache.length ? 'none' : '';
    $('#tracking-list').innerHTML = list.map(function (t) {
      var link = /^https?:\/\//i.test(t.url || '')
        ? '<a class="official" href="' + esc(t.url) + '" target="_blank" rel="noopener" data-official="' + t.id + '">官方閱讀 ↗</a>'
        : '';
      return '<article class="list-card"><h3>' + esc(t.title) + '</h3>' +
        '<div><span class="chip">' + esc(t.status) + '</span>' +
        (t.platform ? '<span class="chip">' + esc(t.platform) + '</span>' : '') +
        (t.author ? '<span class="chip">' + esc(t.author) + '</span>' : '') + '</div>' +
        '<p class="muted">讀到：' + esc(t.chapter || '未記錄') +
        (t.lastOpened ? '・上次開啟 ' + new Date(t.lastOpened).toLocaleDateString('zh-TW') : '') + '</p>' +
        (t.note ? '<p>' + esc(t.note) + '</p>' : '') +
        '<div class="card-actions">' + link +
        '<button data-edit-tracking="' + t.id + '">編輯</button>' +
        '<button class="danger" data-delete-tracking="' + t.id + '">刪除</button></div></article>';
    }).join('');

    $$('#tracking-list [data-official]').forEach(function (a) {
      a.addEventListener('click', function () {
        var t = trackingCache.filter(function (x) { return x.id === a.dataset.official; })[0];
        if (t) { t.lastOpened = Date.now(); dbPut('tracking', t); }
      });
    });
    $$('#tracking-list [data-edit-tracking]').forEach(function (btn) {
      btn.addEventListener('click', function () { openTrackingDialog(btn.dataset.editTracking); });
    });
    $$('#tracking-list [data-delete-tracking]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!confirm('確定刪除這筆追書紀錄？')) return;
        dbDelete('tracking', btn.dataset.deleteTracking).then(renderTracking);
      });
    });
  });
}
$('#tracking-search').addEventListener('input', renderTracking);
$('#tracking-filter').addEventListener('change', renderTracking);
$('#btn-tracking-add').addEventListener('click', function () { openTrackingDialog(null); });

function openTrackingDialog(id) {
  var t = id ? trackingCache.filter(function (x) { return x.id === id; })[0] : null;
  $('#tracking-dialog-title').textContent = t ? '編輯追書' : '新增追書';
  $('#tk-id').value = t ? t.id : '';
  $('#tk-title').value = t ? t.title : '';
  $('#tk-author').value = t ? (t.author || '') : '';
  $('#tk-platform').value = t ? (t.platform || '') : '';
  $('#tk-url').value = t ? (t.url || '') : '';
  $('#tk-chapter').value = t ? (t.chapter || '') : '';
  $('#tk-status').value = t ? t.status : '追更中';
  $('#tk-note').value = t ? (t.note || '') : '';
  $('#tracking-error').textContent = '';
  $('#tracking-dialog').showModal();
}
$('#tracking-save').addEventListener('click', function (ev) {
  ev.preventDefault();
  var title = $('#tk-title').value.trim();
  var url = $('#tk-url').value.trim();
  if (!title) { $('#tracking-error').textContent = '請填書名'; return; }
  if (url && !/^https?:\/\//i.test(url)) {
    $('#tracking-error').textContent = '官方連結必須以 http:// 或 https:// 開頭';
    return;
  }
  var existing = trackingCache.filter(function (x) { return x.id === $('#tk-id').value; })[0];
  var row = {
    id: $('#tk-id').value || uid(),
    title: title,
    author: $('#tk-author').value.trim(),
    platform: $('#tk-platform').value.trim(),
    url: url,
    chapter: $('#tk-chapter').value.trim(),
    status: $('#tk-status').value,
    note: $('#tk-note').value.trim(),
    lastOpened: existing ? existing.lastOpened : null,
    updatedAt: Date.now()
  };
  dbPut('tracking', row).then(function () {
    $('#tracking-dialog').close();
    toast('已儲存追書');
    renderTracking();
  });
});

/* ---------- 書籤清單 ---------- */
function renderBookmarks() {
  return Promise.all([dbGetAll('bookmarks'), dbGetAll('books')]).then(function (res) {
    var marks = res[0].sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    var bookMap = {};
    res[1].forEach(function (b) { bookMap[b.id] = b.title; });
    $('#bookmark-empty').style.display = marks.length ? 'none' : '';
    $('#bookmark-list').innerHTML = marks.map(function (m) {
      return '<article class="list-card"><h3>' + esc(bookMap[m.bookId] || '（已刪除的書）') + '</h3>' +
        '<p class="muted">' + esc(m.chapterTitle || '') + '</p>' +
        '<p>' + esc(m.snippet || '') + '</p>' +
        '<div class="card-actions">' +
        '<button class="primary" data-jump-bookmark="' + m.id + '">跳到這裡</button>' +
        '<button class="danger" data-delete-bookmark="' + m.id + '">刪除</button></div></article>';
    }).join('');
    $$('#bookmark-list [data-jump-bookmark]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var m = marks.filter(function (x) { return x.id === btn.dataset.jumpBookmark; })[0];
        if (m) openBook(m.bookId, { chapter: m.chapter, offset: m.offset || 0 });
      });
    });
    $$('#bookmark-list [data-delete-bookmark]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        dbDelete('bookmarks', btn.dataset.deleteBookmark).then(renderBookmarks);
      });
    });
  });
}

/* ---------- 設定表單（設定分頁與閱讀器共用） ---------- */
function segControl(name, options, current) {
  return '<div class="seg" data-seg="' + name + '">' + options.map(function (o) {
    return '<button type="button" data-value="' + esc(o.value) + '"' +
      (String(o.value) === String(current) ? ' class="active"' : '') + '>' + esc(o.label) + '</button>';
  }).join('') + '</div>';
}

function renderSettingsForm(container) {
  if (!container) return;
  dbGetAll('fonts').then(function (fonts) {
    var fontOptions = Object.keys(FONT_STACKS).map(function (k) {
      return { value: k, label: FONT_STACKS[k].label };
    }).concat(fonts.map(function (f) { return { value: 'custom:' + f.name, label: f.name }; }));

    container.innerHTML =
      row('背景主題', segControl('theme', Object.keys(THEMES).map(function (k) {
        return { value: k, label: THEMES[k].label };
      }), settings.theme)) +
      row('字體', segControl('fontFamily', fontOptions, settings.fontFamily) +
        '<div class="btn-row"><label class="muted">上傳自訂字體（woff2／woff／ttf／otf，9MB 內）' +
        '<input type="file" data-font-upload accept=".woff2,.woff,.ttf,.otf"></label></div>' +
        fonts.map(function (f) {
          return '<div class="btn-row"><span>' + esc(f.name) + '</span>' +
            '<button type="button" class="danger" data-font-remove="' + esc(f.name) + '">移除字體</button></div>';
        }).join('')) +
      sliderRow('字體大小', 'fontSize', 14, 32, 1, settings.fontSize, 'px') +
      sliderRow('行距', 'lineHeight', 1.4, 2.6, 0.1, settings.lineHeight, '') +
      sliderRow('字距', 'letterSpacing', 0, 0.3, 0.01, settings.letterSpacing, 'em') +
      row('簡體轉繁體', segControl('s2t', [
        { value: 'off', label: '關閉' }, { value: 'on', label: '開啟（台灣用詞）' }
      ], settings.s2t ? 'on' : 'off')) +
      row('排版方向', segControl('vertical', [
        { value: 'off', label: '橫式' }, { value: 'on', label: '直式（靠上、右至左）' }
      ], settings.vertical ? 'on' : 'off')) +
      row('翻頁方式', segControl('paged', [
        { value: 'on', label: '分頁閱讀' }, { value: 'off', label: '連續捲動' }
      ], settings.paged ? 'on' : 'off')) +
      '<p class="muted">預覽：<span data-preview style="font-family:' + esc(fontStack()) +
      ';font-size:' + settings.fontSize + 'px;line-height:' + settings.lineHeight +
      ';letter-spacing:' + settings.letterSpacing + 'em">天地玄黃，宇宙洪荒。日月盈昃，辰宿列張。</span></p>';

    function row(label, control) {
      return '<div class="setting-row"><label>' + label + '</label><div class="control">' + control + '</div></div>';
    }
    function sliderRow(label, key, min, max, step, value, unit) {
      return row(label, '<input type="range" data-slider="' + key + '" min="' + min + '" max="' + max +
        '" step="' + step + '" value="' + value + '"><span class="val" data-slider-val="' + key + '">' +
        value + unit + '</span>');
    }

    container.querySelectorAll('[data-seg]').forEach(function (seg) {
      seg.querySelectorAll('button').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var key = seg.dataset.seg;
          var val = btn.dataset.value;
          if (key === 's2t' || key === 'vertical' || key === 'paged') settings[key] = val === 'on';
          else settings[key] = val;
          applyTheme();
          saveSettings();
          renderSettingsForm(container);
          if (readerState.book) renderChapter(true);
        });
      });
    });
    container.querySelectorAll('[data-slider]').forEach(function (input) {
      input.addEventListener('input', function () {
        var key = input.dataset.slider;
        settings[key] = parseFloat(input.value);
        var unit = key === 'fontSize' ? 'px' : key === 'letterSpacing' ? 'em' : '';
        container.querySelector('[data-slider-val="' + key + '"]').textContent =
          (key === 'letterSpacing' ? settings[key].toFixed(2) : settings[key]) + unit;
        var preview = container.querySelector('[data-preview]');
        if (preview) {
          preview.style.fontSize = settings.fontSize + 'px';
          preview.style.lineHeight = settings.lineHeight;
          preview.style.letterSpacing = settings.letterSpacing + 'em';
        }
      });
      input.addEventListener('change', function () {
        saveSettings();
        if (readerState.book) renderChapter(true);
      });
    });
    var upload = container.querySelector('[data-font-upload]');
    if (upload) upload.addEventListener('change', function () {
      var file = upload.files[0];
      if (!file) return;
      if (file.size > 9 * 1024 * 1024) { toast('字體檔案超過 9MB'); return; }
      var name = file.name.replace(/\.(woff2|woff|ttf|otf)$/i, '');
      file.arrayBuffer().then(function (data) {
        var record = { name: name, data: data };
        return loadCustomFont(record).then(function () {
          return dbPut('fonts', record);
        }).then(function () {
          settings.fontFamily = 'custom:' + name;
          saveSettings();
          toast('已加入自訂字體：' + name);
          renderSettingsForm(container);
          if (readerState.book) renderChapter(true);
        });
      }).catch(function () { toast('字體載入失敗，請確認檔案格式'); });
    });
    container.querySelectorAll('[data-font-remove]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var name = btn.dataset.fontRemove;
        dbDelete('fonts', name).then(function () {
          if (settings.fontFamily === 'custom:' + name) {
            settings.fontFamily = 'ming';
            saveSettings();
          }
          toast('已移除字體');
          renderSettingsForm(container);
          if (readerState.book) renderChapter(true);
        });
      });
    });
  });
}

function updateStorageInfo() {
  var el = $('#storage-info');
  if (!el) return;
  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(function (est) {
      var used = est.usage ? (est.usage / 1024 / 1024).toFixed(1) : '?';
      el.textContent = '本機資料約使用 ' + used + ' MB（存在這台裝置的瀏覽器 IndexedDB）。';
    }).catch(function () {});
  }
}

/* ---------- 備份匯出／匯入 ---------- */
function bufferToBase64(buf) {
  var bytes = new Uint8Array(buf);
  var bin = '';
  for (var i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
function base64ToBuffer(b64) {
  var bin = atob(b64);
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
$('#btn-export').addEventListener('click', function () {
  Promise.all(['books', 'chapters', 'bookmarks', 'tracking', 'settings', 'fonts'].map(dbGetAll))
    .then(function (res) {
      var data = {
        app: 'novel-reader-pwa', version: 1, exportedAt: new Date().toISOString(),
        books: res[0], chapters: res[1], bookmarks: res[2], tracking: res[3],
        settings: res[4],
        fonts: res[5].map(function (f) { return { name: f.name, data: bufferToBase64(f.data) }; })
      };
      var blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'novel-reader-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      toast('備份已匯出');
    }).catch(function (err) { toast('匯出失敗：' + err.message); });
});
$('#btn-import-backup').addEventListener('click', function () { $('#backup-file').click(); });
$('#backup-file').addEventListener('change', function () {
  var file = this.files[0];
  this.value = '';
  if (!file) return;
  file.text().then(function (text) {
    var data = JSON.parse(text);
    if (data.app !== 'novel-reader-pwa') throw new Error('這不是本閱讀器的備份檔');
    if (!confirm('匯入備份會取代這台裝置目前的全部書籍、進度、書籤、追書與設定，確定繼續？')) return;
    var stores = ['books', 'chapters', 'bookmarks', 'tracking', 'settings', 'fonts'];
    return Promise.all(stores.map(dbClear)).then(function () {
      return Promise.all([
        dbPutMany('books', data.books || []),
        dbPutMany('chapters', data.chapters || []),
        dbPutMany('bookmarks', data.bookmarks || []),
        dbPutMany('tracking', data.tracking || []),
        dbPutMany('settings', data.settings || []),
        dbPutMany('fonts', (data.fonts || []).map(function (f) {
          return { name: f.name, data: base64ToBuffer(f.data) };
        }))
      ]);
    }).then(function () {
      return loadSettings().then(loadAllCustomFonts);
    }).then(function () {
      toast('備份已匯入');
      renderShelf();
    });
  }).catch(function (err) { toast('匯入備份失敗：' + err.message); });
});

/* ---------- 閱讀器 ---------- */
var readerState = {
  book: null, chapters: [], chapter: 0,
  pages: [], pageStarts: [], page: 0,
  pendingLastPage: false, pendingOffset: null,
  paragraphs: [], chapterText: ''
};

function openBook(id, jump) {
  return Promise.all([dbGet('books', id), dbChapters(id)]).then(function (res) {
    var book = res[0];
    if (!book) { toast('找不到這本書'); return; }
    readerState.book = book;
    readerState.chapters = res[1];
    var p = book.progress || {};
    readerState.chapter = jump && typeof jump.chapter === 'number'
      ? Math.max(0, Math.min(jump.chapter, res[1].length - 1))
      : Math.max(0, Math.min(p.chapter || 0, res[1].length - 1));
    readerState.pendingOffset = jump && typeof jump.offset === 'number'
      ? jump.offset : (typeof p.offset === 'number' ? p.offset : 0);
    readerState.pendingLastPage = false;
    $('#reader').hidden = false;
    document.body.style.overflow = 'hidden';
    $('#toc-drawer').hidden = true;
    $('#reader-search-box').hidden = true;
    $('#reader-settings').hidden = true;
    renderChapter(false);
    $('#reader-content').focus();
  });
}
function closeReader() {
  stopTts();
  saveProgress();
  $('#reader').hidden = true;
  document.body.style.overflow = '';
  readerState.book = null;
  renderShelf();
}
$('#reader-back').addEventListener('click', closeReader);

function currentChapter() { return readerState.chapters[readerState.chapter]; }

function chapterParagraphs() {
  var ch = currentChapter();
  var text = maybeConvert(ch ? ch.content : '');
  readerState.chapterText = text;
  return text.split(/\n+/).map(function (p) { return p.trim(); }).filter(Boolean);
}

function contentStyle(el) {
  el.style.fontFamily = fontStack();
  el.style.fontSize = settings.fontSize + 'px';
  el.style.lineHeight = settings.lineHeight;
  el.style.letterSpacing = settings.letterSpacing + 'em';
}

function renderChapter(preservePosition) {
  if (!readerState.book) return;
  var ch = currentChapter();
  if (!ch) return;
  var offset = preservePosition ? currentOffset() : readerState.pendingOffset;
  readerState.paragraphs = chapterParagraphs();
  $('#reader-title').textContent = maybeConvert(readerState.book.title) +
    '・' + maybeConvert(ch.title);
  var content = $('#reader-content');
  contentStyle(content);
  content.classList.toggle('vertical', settings.vertical);
  content.classList.toggle('paged', settings.paged);
  $('#reader').classList.toggle('paged-mode', settings.paged);

  if (settings.paged) {
    paginate();
    if (readerState.pendingLastPage) {
      readerState.page = readerState.pages.length - 1;
      readerState.pendingLastPage = false;
    } else {
      readerState.page = pageForOffset(offset || 0);
    }
    readerState.pendingOffset = null;
    showPage();
  } else {
    content.innerHTML = '<div class="chapter-title">' + esc(maybeConvert(ch.title)) + '</div>' +
      readerState.paragraphs.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('');
    var ratio = readerState.chapterText.length
      ? Math.min(1, (offset || 0) / readerState.chapterText.length) : 0;
    requestAnimationFrame(function () {
      if (settings.vertical) {
        content.scrollLeft = -(content.scrollWidth - content.clientWidth) * ratio;
      } else {
        content.scrollTop = (content.scrollHeight - content.clientHeight) * ratio;
      }
      updatePageInfo();
    });
    readerState.pendingOffset = null;
  }
  saveProgress();
}

/* 分頁切割：用隱藏量測區逐段放入，超過一屏就換頁；長段落以二分搜尋切字 */
function paginate() {
  var content = $('#reader-content');
  var ch = currentChapter();
  var measurer = document.createElement('div');
  measurer.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0;overflow:hidden;';
  measurer.style.width = content.clientWidth + 'px';
  measurer.style.height = content.clientHeight + 'px';
  measurer.style.padding = getComputedStyle(content).padding;
  if (settings.vertical) measurer.style.writingMode = 'vertical-rl';
  contentStyle(measurer);
  $('#reader-body').appendChild(measurer);

  function overflows() {
    return settings.vertical
      ? measurer.scrollWidth > measurer.clientWidth + 1
      : measurer.scrollHeight > measurer.clientHeight + 1;
  }
  function makeTitle() {
    var d = document.createElement('div');
    d.className = 'chapter-title';
    d.textContent = maybeConvert(ch.title);
    return d;
  }
  function makePara(text) {
    var p = document.createElement('p');
    p.textContent = text;
    return p;
  }

  var pages = [];
  var starts = [];
  var pageParas = [];
  var offset = 0;
  var pageStart = 0;

  function flushPage() {
    pages.push(pageParas);
    starts.push(pageStart);
    pageParas = [];
    measurer.innerHTML = '';
    pageStart = offset;
  }

  measurer.appendChild(makeTitle());
  readerState.paragraphs.forEach(function (para) {
    var rest = para;
    while (rest.length) {
      var node = makePara(rest);
      measurer.appendChild(node);
      if (!overflows()) {
        pageParas.push(rest);
        offset += rest.length + 1;
        rest = '';
      } else {
        measurer.removeChild(node);
        // 二分搜尋這一頁還能放多少字
        var lo = 0, hi = rest.length;
        while (lo < hi) {
          var mid = Math.ceil((lo + hi) / 2);
          var test = makePara(rest.slice(0, mid));
          measurer.appendChild(test);
          var over = overflows();
          measurer.removeChild(test);
          if (over) hi = mid - 1; else lo = mid;
        }
        if (lo === 0) {
          if (pageParas.length === 0 && pages.length === 0) {
            // 連標題加一字都放不下（極端小視窗）：強制放一字避免無限迴圈
            lo = 1;
          } else {
            flushPage();
            continue;
          }
        }
        var piece = rest.slice(0, lo);
        measurer.appendChild(makePara(piece));
        pageParas.push(piece);
        offset += lo;
        rest = rest.slice(lo);
        if (rest.length) flushPage();
        else offset += 1;
      }
    }
  });
  flushPage();
  measurer.remove();
  readerState.pages = pages.length ? pages : [[]];
  readerState.pageStarts = starts;
}

function pageForOffset(offset) {
  var idx = 0;
  for (var i = 0; i < readerState.pageStarts.length; i++) {
    if (readerState.pageStarts[i] <= offset) idx = i;
  }
  return idx;
}
function currentOffset() {
  if (!readerState.book) return 0;
  if (settings.paged) return readerState.pageStarts[readerState.page] || 0;
  var content = $('#reader-content');
  var ratio = 0;
  if (settings.vertical) {
    var maxX = content.scrollWidth - content.clientWidth;
    ratio = maxX > 0 ? Math.abs(content.scrollLeft) / maxX : 0;
  } else {
    var maxY = content.scrollHeight - content.clientHeight;
    ratio = maxY > 0 ? content.scrollTop / maxY : 0;
  }
  return Math.round(ratio * readerState.chapterText.length);
}
function currentFrac() {
  if (settings.paged) {
    return readerState.pages.length
      ? (readerState.page + 1) / readerState.pages.length : 0;
  }
  var len = readerState.chapterText.length;
  return len ? Math.min(1, currentOffset() / len) : 0;
}

function showPage() {
  var content = $('#reader-content');
  var ch = currentChapter();
  var paras = readerState.pages[readerState.page] || [];
  content.innerHTML =
    (readerState.page === 0
      ? '<div class="chapter-title">' + esc(maybeConvert(ch.title)) + '</div>' : '') +
    paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('');
  content.scrollTop = 0;
  content.scrollLeft = 0;
  updatePageInfo();
  saveProgress();
}
function updatePageInfo() {
  var total = readerState.chapters.length;
  var info = '第 ' + (readerState.chapter + 1) + ' / ' + total + ' 章';
  if (settings.paged) {
    info += '・本章第 ' + (readerState.page + 1) + ' / ' + readerState.pages.length + ' 頁';
  }
  info += '・全書 ' + progressPercent(readerState.book) + '%';
  $('#reader-page-info').textContent = info;
  $('#reader-prev').textContent = settings.paged ? '上一頁' : '上一章';
  $('#reader-next').textContent = settings.paged ? '下一頁' : '下一章';
}

var saveTimer = null;
function saveProgress() {
  if (!readerState.book) return;
  var book = readerState.book;
  book.progress = {
    chapter: readerState.chapter,
    page: readerState.page,
    offset: currentOffset(),
    frac: currentFrac(),
    updatedAt: Date.now()
  };
  book.updatedAt = Date.now();
  updatePageInfo();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(function () { dbPut('books', book); }, 300);
}

function nextPage() {
  if (!readerState.book) return;
  if (!settings.paged) return goChapter(readerState.chapter + 1, 0);
  if (readerState.page < readerState.pages.length - 1) {
    readerState.page++;
    showPage();
  } else if (readerState.chapter < readerState.chapters.length - 1) {
    goChapter(readerState.chapter + 1, 0);
  } else {
    toast('已經是最後一頁了');
  }
}
function prevPage() {
  if (!readerState.book) return;
  if (!settings.paged) return goChapter(readerState.chapter - 1, 0);
  if (readerState.page > 0) {
    readerState.page--;
    showPage();
  } else if (readerState.chapter > 0) {
    readerState.pendingLastPage = true;
    goChapter(readerState.chapter - 1, null);
  } else {
    toast('已經是第一頁了');
  }
}
function goChapter(index, offset) {
  if (index < 0 || index >= readerState.chapters.length) {
    toast(index < 0 ? '已經是第一章了' : '已經是最後一章了');
    return;
  }
  stopTts();
  readerState.chapter = index;
  readerState.pendingOffset = offset;
  renderChapter(false);
}
$('#reader-next').addEventListener('click', nextPage);
$('#reader-prev').addEventListener('click', prevPage);
$('#tap-left').addEventListener('click', function () {
  if (settings.vertical) nextPage(); else prevPage();
});
$('#tap-right').addEventListener('click', function () {
  if (settings.vertical) prevPage(); else nextPage();
});

/* 滑動翻頁 */
var touchStartX = null;
$('#reader-body').addEventListener('touchstart', function (e) {
  touchStartX = e.changedTouches[0].clientX;
}, { passive: true });
$('#reader-body').addEventListener('touchend', function (e) {
  if (touchStartX === null || !settings.paged) return;
  var dx = e.changedTouches[0].clientX - touchStartX;
  touchStartX = null;
  if (Math.abs(dx) < 50) return;
  var swipeLeft = dx < 0;
  if (settings.vertical) { if (swipeLeft) prevPage(); else nextPage(); }
  else { if (swipeLeft) nextPage(); else prevPage(); }
}, { passive: true });

document.addEventListener('keydown', function (e) {
  if (!readerState.book || $('#reader').hidden) return;
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
    e.preventDefault();
    if (settings.vertical && e.key === 'ArrowRight') prevPage(); else nextPage();
  } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
    e.preventDefault();
    if (settings.vertical && e.key === 'ArrowLeft') nextPage(); else prevPage();
  } else if (e.key === 'Escape') {
    closeReader();
  }
});

/* 捲動模式進度保存 */
var scrollTimer = null;
$('#reader-content').addEventListener('scroll', function () {
  if (settings.paged || !readerState.book) return;
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(saveProgress, 400);
});

/* 視窗尺寸改變重新分頁並保留位置 */
var resizeTimer = null;
window.addEventListener('resize', function () {
  if (!readerState.book || $('#reader').hidden) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(function () { renderChapter(true); }, 250);
});

/* 目錄 */
$('#reader-toc-btn').addEventListener('click', function () {
  var drawer = $('#toc-drawer');
  drawer.hidden = !drawer.hidden;
  $('#reader-search-box').hidden = true;
  $('#reader-settings').hidden = true;
  if (!drawer.hidden) renderToc('');
});
$('#toc-close').addEventListener('click', function () { $('#toc-drawer').hidden = true; });
$('#toc-search').addEventListener('input', function () { renderToc(this.value.trim()); });
function renderToc(query) {
  var html = readerState.chapters.map(function (ch, i) {
    var title = maybeConvert(ch.title);
    if (query && title.indexOf(query) === -1 && ch.title.indexOf(query) === -1) return '';
    return '<button class="toc-item' + (i === readerState.chapter ? ' current' : '') +
      '" data-chapter="' + i + '">' + esc(title) + '</button>';
  }).join('');
  $('#toc-list').innerHTML = html || '<p class="empty">找不到符合的章節</p>';
  $$('#toc-list [data-chapter]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      $('#toc-drawer').hidden = true;
      goChapter(parseInt(btn.dataset.chapter, 10), 0);
    });
  });
  var current = $('#toc-list .toc-item.current');
  if (current && !query) current.scrollIntoView({ block: 'center' });
}

/* 全文搜尋 */
$('#reader-search-btn').addEventListener('click', function () {
  var box = $('#reader-search-box');
  box.hidden = !box.hidden;
  $('#toc-drawer').hidden = true;
  $('#reader-settings').hidden = true;
  if (!box.hidden) $('#book-search-input').focus();
});
$('#book-search-close').addEventListener('click', function () { $('#reader-search-box').hidden = true; });
function runBookSearch() {
  var q = $('#book-search-input').value.trim();
  var box = $('#book-search-results');
  if (!q) { box.innerHTML = ''; return; }
  var hits = [];
  readerState.chapters.forEach(function (ch, ci) {
    var text = ch.content;
    var idx = text.indexOf(q);
    var count = 0;
    while (idx !== -1 && count < 3 && hits.length < 100) {
      hits.push({ chapter: ci, offset: idx, chapterTitle: ch.title,
        snippet: text.slice(Math.max(0, idx - 30), idx + q.length + 30) });
      idx = text.indexOf(q, idx + q.length);
      count++;
    }
  });
  if (!hits.length) { box.innerHTML = '<p class="empty">找不到「' + esc(q) + '」</p>'; return; }
  box.innerHTML = '<p class="muted">共 ' + hits.length + ' 處（每章最多顯示 3 處）</p>' +
    hits.map(function (h, i) {
      var snip = esc(maybeConvert(h.snippet)).split(esc(maybeConvert(q)))
        .join('<mark>' + esc(maybeConvert(q)) + '</mark>');
      return '<button class="search-hit" data-hit="' + i + '"><strong>' +
        esc(maybeConvert(h.chapterTitle)) + '</strong><br>…' + snip + '…</button>';
    }).join('');
  $$('#book-search-results [data-hit]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var h = hits[parseInt(btn.dataset.hit, 10)];
      $('#reader-search-box').hidden = true;
      readerState.chapter = h.chapter;
      readerState.pendingOffset = h.offset;
      renderChapter(false);
    });
  });
}
$('#book-search-go').addEventListener('click', runBookSearch);
$('#book-search-input').addEventListener('keydown', function (e) {
  if (e.key === 'Enter') runBookSearch();
});

/* 書籤 */
$('#reader-bookmark-btn').addEventListener('click', function () {
  if (!readerState.book) return;
  var offset = currentOffset();
  var mark = {
    id: uid(),
    bookId: readerState.book.id,
    chapter: readerState.chapter,
    chapterTitle: currentChapter().title,
    offset: offset,
    snippet: readerState.chapterText.slice(offset, offset + 60).replace(/\n/g, ' '),
    createdAt: Date.now()
  };
  dbPut('bookmarks', mark).then(function () { toast('已加入書籤'); });
});

/* 閱讀設定面板 */
$('#reader-settings-btn').addEventListener('click', function () {
  var panel = $('#reader-settings');
  panel.hidden = !panel.hidden;
  $('#toc-drawer').hidden = true;
  $('#reader-search-box').hidden = true;
  if (!panel.hidden) renderSettingsForm($('#reader-settings-form'));
});
$('#reader-settings-close').addEventListener('click', function () {
  $('#reader-settings').hidden = true;
});

/* TTS 朗讀本章 */
var ttsSpeaking = false;
function stopTts() {
  if (window.speechSynthesis) speechSynthesis.cancel();
  ttsSpeaking = false;
  $('#reader-tts-btn').textContent = '朗讀';
}
$('#reader-tts-btn').addEventListener('click', function () {
  if (!window.speechSynthesis) { toast('此瀏覽器不支援朗讀'); return; }
  if (ttsSpeaking) { stopTts(); return; }
  var text = maybeConvert(currentChapter().title) + '。' + readerState.chapterText;
  // 分段朗讀，避免長文本被瀏覽器截斷
  var chunks = text.match(/[^。！？\n]+[。！？\n]?/g) || [text];
  var merged = [];
  var buf = '';
  chunks.forEach(function (c) {
    buf += c;
    if (buf.length > 180) { merged.push(buf); buf = ''; }
  });
  if (buf) merged.push(buf);
  merged.forEach(function (chunk) {
    var utter = new SpeechSynthesisUtterance(chunk);
    utter.lang = 'zh-TW';
    speechSynthesis.speak(utter);
  });
  ttsSpeaking = true;
  $('#reader-tts-btn').textContent = '停止';
  var check = setInterval(function () {
    if (!speechSynthesis.speaking && !speechSynthesis.pending) {
      clearInterval(check);
      if (ttsSpeaking) stopTts();
    }
  }, 500);
});

/* ---------- 初始化 ---------- */
loadSettings()
  .then(loadAllCustomFonts)
  .then(function () { renderShelf(); })
  .catch(function (err) { toast('初始化失敗：' + err.message); });

if ('serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' ||
     location.hostname === '127.0.0.1')) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  });
}

})();
