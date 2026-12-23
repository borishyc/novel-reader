# 我的閱讀器 PWA — GitHub Pages + Firebase Google 同步準備版

此版本以使用者提供的 `novel-reader-pwa.zip` 為底稿，保留原有 TXT／EPUB、IndexedDB、閱讀器、追書、書籤、備份、排版及離線功能，新增 Google 登入與 Firestore 同步模組。

## 已新增
- APP 名稱改為「我的閱讀器」。
- 設定頁加入 Google 登入、立即同步、登出。
- Firebase SDK 延遲載入；Firebase 尚未設定／網路無法連線時，本機閱讀功能仍可使用。
- 使用 Google OAuth redirect，較適合 iOS Safari／主畫面 PWA。
- Firestore 以使用者 UID 分隔資料，支援書架、章節正文、閱讀進度、書籤、追書、閱讀設定同步。
- Service Worker 快取版本升級。
- 本機 IndexedDB 結構不變。

## 重要同步範圍
- 目前同步 stores：`books`、`chapters`、`bookmarks`、`tracking`、`settings`。
- 自訂字體二進位檔仍留在本機，不會同步。
- 同步採「同 ID 比較 updatedAt／createdAt，較新資料優先」的合併方式，並加入刪除墓碑，讓刪除動作可跨裝置傳播。衝突還原介面尚待後續補強。\n- IndexedDB 從版本 1 升級至版本 2，新增 `_deleted` 刪除記錄 store；既有書籍與章節資料會保留。
- 章節正文會同步至你的 Firebase Firestore。請只同步你有權使用／備份的內容。Firestore 有儲存與讀寫配額，書籍量大時可能產生費用；請先在 Firebase Console 設定預算提醒。
- Firestore 單一文件上限約 1 MiB；若單章超過限制，該筆同步會失敗並顯示錯誤。

## A. 建立 Firebase 專案
1. 開啟 https://console.firebase.google.com/ ，建立新專案，例如 `novel-reader-boris`。
2. 專案設定 → 一般 → 新增 Web App，名稱填「我的閱讀器」。
3. 複製 Firebase Web App config，填入本資料夾 `firebase-config.js`。
   - `apiKey`、`authDomain`、`projectId`、`appId` 為 Firebase 前端設定，不是服務帳號私鑰。
4. Firebase Console → Authentication → 開始使用 → Sign-in method → 啟用 Google。
5. Authentication → Settings → Authorized domains，加入 `borishyc.github.io`。
6. Firebase Console → Firestore Database → Create database。
7. 建議先選 Production mode，再到 Rules 貼上以下規則並發布：

```text
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId}/{collectionName}/{documentId} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }
  }
}
```

此規則限制每個登入者只能讀寫自己的 `users/{uid}` 資料。不要使用允許所有人讀寫的測試規則。

## B. 建立 GitHub Repository
在 GitHub 登入 `borishyc` 帳號：
1. 開啟 https://github.com/new
2. Repository name：`novel-reader`
3. 選 Public（GitHub Pages 免費方案通常需要 Public repository；若你的方案支援 Private Pages，也可選 Private）。
4. 不要勾選 README、.gitignore 或 License（建立空 Repository）。
5. 建立完成後，將本資料夾內所有檔案及 `icons/` 資料夾上傳到 Repository 根目錄。確保 `index.html` 位於根目錄。

## C. 開啟 GitHub Pages
1. Repository → Settings → Pages。
2. Build and deployment 選 Deploy from a branch。
3. Branch 選 `main`，資料夾選 `/ (root)`，按 Save。
4. 等待部署完成，網址應為 `https://borishyc.github.io/novel-reader/`。

## D. Google 登入測試
1. 使用 HTTPS 網址開啟網站。
2. 設定 → 帳號與雲端同步 → 使用 Google 登入。
3. 首次登入後會自動同步；也可按「立即同步」。
4. 在另一台裝置開啟同一網址、登入同一 Google 帳號，資料會合併同步。

## E. 本機測試
請在本資料夾執行：
`python -m http.server 8000`
開啟 `http://localhost:8000`。Firebase Google OAuth 仍需在 Firebase 授權網域中加入 `localhost`。

## 注意
- 不要把 Firebase Admin SDK service account JSON 放入前端或 GitHub。
- 這份程式只包含 Firebase Web App 設定範本，尚未包含你的專案設定。
- 若 GitHub Repository 尚未建立，請先依 B 建立；建立後才能把檔案推送到該 Repository。
