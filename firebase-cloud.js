// 我的閱讀器：Firebase Google 登入與 Firestore 同步。
// SDK 僅在設定完成後載入；Firebase 未設定或 CDN 失敗不會阻斷本機閱讀器。
const $ = (s) => document.querySelector(s);
let firebase = null;
let auth = null;
let store = null;
let currentUser = null;
let syncTimer = null;
let syncing = false;
let ready = false;
const SYNC_STORES = ["books", "chapters", "bookmarks", "tracking", "settings", "_deleted"];
const FIREBASE_VERSION = "11.10.0";

function status(message) {
  const el = $("#cloud-status");
  if (el) el.textContent = message;
}
function account(message) {
  const el = $("#cloud-account");
  if (el) el.textContent = message;
  const signIn = $("#cloud-google-signin");
  const sync = $("#cloud-sync-now");
  const signOut = $("#cloud-signout");
  if (signIn) signIn.disabled = !!currentUser;
  if (sync) sync.disabled = !currentUser || !ready;
  if (signOut) signOut.disabled = !currentUser;
}
function firebaseConfigured(config) {
  return config && config.apiKey && !String(config.apiKey).includes("YOUR_") &&
    config.projectId && !String(config.projectId).includes("YOUR_");
}
async function loadFirebase() {
  if (firebase) return firebase;
  const config = (await import("./firebase-config.js")).default;
  if (!firebaseConfigured(config)) throw new Error("尚未設定 Firebase，請先依 README 完成 Firebase 專案設定。");
  const [appMod, authMod, firestoreMod] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`),
    import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore.js`)
  ]);
  const app = appMod.initializeApp(config);
  auth = authMod.getAuth(app);
  store = firestoreMod.getFirestore(app);
  firebase = { ...authMod, ...firestoreMod };
  await authMod.setPersistence(auth, authMod.browserLocalPersistence);
  authMod.onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    account(user ? "登入帳號：" + (user.email || user.displayName || user.uid) : "尚未登入");
    if (user) {
      ready = true;
      try { await syncAll(); }
      catch (e) { status("登入成功，但同步失敗：" + e.message); }
    } else {
      status("已連線 Firebase，請使用 Google 登入。");
    }
  });

  return firebase;
}
function keyFor(storeName, row) {
  if (storeName === "settings") return row.key;
  return row.id;
}
function updatedAt(row) {
  if (!row) return 0;
  return Number(row.updatedAt || row.createdAt || row.lastOpened || row.deletedAt || 0);
}
function safeDocId(value) {
  return encodeURIComponent(String(value)).replace(/\./g, "%2E");
}
async function getLocal(storeName) {
  return window.NovelReaderDB.getAll(storeName);
}
async function applyCloudRows(storeName, rows) {
  if (!rows.length) return;
  window.__cloudApplying = true;
  try { await window.NovelReaderDB.putMany(storeName, rows); }
  finally { window.__cloudApplying = false; }
}
async function syncCollection(storeName) {
  status("正在同步「" + storeName + "」：讀取雲端資料…");
  const col = firebase.collection(store, "users", currentUser.uid, storeName);
  const snap = await firebase.getDocs(col);
  const cloudMap = new Map();
  snap.forEach((d) => cloudMap.set(d.id, d.data().payload));
  status("正在同步「" + storeName + "」：比對本機與雲端資料…");
  const localRows = await getLocal(storeName);
  const merged = new Map();
  localRows.forEach((row) => merged.set(String(keyFor(storeName, row)), row));
  const cloudWrites = [];
  const localWrites = [];
  for (const [key, cloudRow] of cloudMap.entries()) {
    const localRow = merged.get(String(keyFor(storeName, cloudRow)));
    if (!localRow || updatedAt(cloudRow) > updatedAt(localRow)) {
      localWrites.push(cloudRow);
      merged.set(String(keyFor(storeName, cloudRow)), cloudRow);
    } else if (updatedAt(localRow) > updatedAt(cloudRow)) {
      cloudWrites.push(localRow);
    } else if (JSON.stringify(localRow) !== JSON.stringify(cloudRow)) {
      cloudWrites.push(localRow);
    }
  }
  for (const [key, row] of merged.entries()) {
    if (!cloudMap.has(safeDocId(key))) cloudWrites.push(row);
  }
  status("正在同步「" + storeName + "」：下載 " + localWrites.length + " 筆、上傳 " + cloudWrites.length + " 筆…");
  await applyCloudRows(storeName, localWrites);
  // Firestore 單次提交也受整個 request 大小限制；用較小批次降低大量正文上傳的風險。
  const BATCH_MAX_DOCS = 10;
  for (let i = 0; i < cloudWrites.length; i += BATCH_MAX_DOCS) {
    const rows = cloudWrites.slice(i, i + BATCH_MAX_DOCS);
    status("正在同步「" + storeName + "」：上傳第 " + (i + 1) + "～" + (i + rows.length) + " / " + cloudWrites.length + " 筆…");
    const batch = firebase.writeBatch(store);
    rows.forEach((row) => {
      const key = keyFor(storeName, row);
      if (key == null) return;
      const bytes = new TextEncoder().encode(JSON.stringify(row)).length;
      if (bytes > 900000) throw new Error("資料過大，無法同步：" + (row.title || row.id || key) + "（Firestore 單筆文件有大小限制）");
      const ref = firebase.doc(store, "users", currentUser.uid, storeName, safeDocId(key));
      batch.set(ref, { payload: row, updatedAt: updatedAt(row) });
    });
    await batch.commit();
  }
  status("「" + storeName + "」同步完成。");
}
async function syncAll() {
  if (!currentUser || !ready || syncing) return;
  syncing = true;
  const btn = $("#cloud-sync-now");
  if (btn) btn.disabled = true;
  status("正在同步資料…");
  try {
    for (let i = 0; i < SYNC_STORES.length; i++) {
      status("同步進度 " + (i + 1) + " / " + SYNC_STORES.length + "：" + SYNC_STORES[i]);
      await syncCollection(SYNC_STORES[i]);
    }
    // 刪除墓碑同步：確保一台裝置刪除的項目不會在另一台裝置重新出現。
    const tombstones = await getLocal("_deleted");
    for (const item of tombstones) {
      if (!SYNC_STORES.includes(item.store) || item.store === "_deleted") continue;
      const target = firebase.doc(store, "users", currentUser.uid, item.store, safeDocId(item.key));
      await firebase.deleteDoc(target);
      await window.NovelReaderDB.deleteRecord(item.store, item.key);
    }
    status("同步完成：" + new Date().toLocaleString("zh-TW"));
    if (window.NovelReaderDB && window.NovelReaderDB.refresh) await window.NovelReaderDB.refresh();
  } catch (e) {
    status("同步失敗：" + (e.message || e));
    throw e;
  } finally {
    syncing = false;
    if (btn) btn.disabled = !currentUser;
  }
}
function scheduleSync() {
  if (!currentUser || !ready || window.__cloudApplying) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncAll().catch(() => {}), 1800);
}
async function signIn() {
  try {
    await loadFirebase();
    const provider = new firebase.GoogleAuthProvider();
    // 使用由使用者點擊直接觸發的 Popup，避免 GitHub Pages 與 Firebase
    // 不同網域時，Redirect 流程受到瀏覽器跨網站儲存限制。
    const result = await firebase.signInWithPopup(auth, provider);
    currentUser = result.user;
    ready = true;
    account("登入帳號：" + (currentUser.email || currentUser.displayName || currentUser.uid));
    status("Google 登入成功，正在同步資料…");
    await syncAll();
  } catch (e) {
    const code = e && e.code ? e.code + "：" : "";
    status("Google 登入失敗：" + code + (e.message || e));
  }
}
async function signOutUser() {
  if (!auth || !firebase) return;
  await firebase.signOut(auth);
  currentUser = null;
  account("已登出");
  status("已登出；本機資料不會刪除。");
}
$("#cloud-google-signin")?.addEventListener("click", signIn);
$("#cloud-sync-now")?.addEventListener("click", () => syncAll().catch(() => {}));
$("#cloud-signout")?.addEventListener("click", () => signOutUser().catch((e) => status(e.message)));

(async function bootCloud() {
  try {
    const config = (await import("./firebase-config.js")).default;
    if (!firebaseConfigured(config)) {
      status("Firebase 尚未設定；本機閱讀功能可正常使用。");
      account("尚未登入");
      return;
    }
    await loadFirebase();
  } catch (e) {
    status("Firebase 初始化失敗（本機閱讀仍可使用）：" + e.message);
  }
})();

window.ReaderCloud = { scheduleSync, syncNow: syncAll };
