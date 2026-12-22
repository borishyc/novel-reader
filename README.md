# 我的閱讀器 PWA — GitHub Pages + Firebase Google 同步準備版

此版本以使用者提供的既有 PWA 為基礎，保留原有 TXT／EPUB 匯入、IndexedDB 本機資料與閱讀功能，新增 Google 登入與 Firestore 同步模組。

## 功能與同步範圍
- APP 名稱：「我的閱讀器」。
- 設定頁加入 Google 登入、立即同步、登出。
- Firebase SDK 延遲載入；Firebase 未設定時，本機閱讀仍可使用。
- Google OAuth 使用 redirect 流程，較適合 iOS Safari／主畫面 PWA。
- Firestore 以登入者 UID 分隔資料，同步書架、章節正文、閱讀進度、書籤、追書與閱讀設定。
- 自訂字體二進位檔仍只保留在本機。
- 同 ID 資料以 updatedAt／createdAt 時間戳較新者優先，並使用刪除墓碑傳播刪除；尚無完整衝突還原介面。
- 單一 Firestore 文件約 1 MiB 上限；過大的單章可能同步失敗。Firestore 使用量可能產生費用，請在 Firebase Console 設定預算提醒。

## 1. Firebase 設定
1. 到 https://console.firebase.google.com/ 建立 Firebase 專案。
2. 專案設定 → 一般 → 新增 Web App，名稱填「我的閱讀器」。
3. 將 Firebase Web App config 填入 `firebase-config.js`（這是前端設定，不是 Admin SDK 私鑰）。
4. Authentication → Sign-in method → 啟用 Google。
5. Authentication → Settings → Authorized domains，加入 `borishyc.github.io`。
6. 建立 Firestore Database，選 Production mode。
7. 在 Firestore Rules 貼上並發布以下規則：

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

不要使用允許所有人讀寫的測試規則，也不要把 service account JSON 放入 GitHub。

## 2. GitHub Pages 部署
1. Repository → Settings → Pages。
2. Build and deployment 選 Deploy from a branch。
3. Branch 選 `main`，資料夾選 `/ (root)`，按 Save。
4. 部署網址：`https://borishyc.github.io/novel-reader/`。

## 3. Google 登入測試
1. 使用 HTTPS 網址開啟網站。
2. 到設定 → 帳號與雲端同步 → 使用 Google 登入。
3. 首次登入後會自動同步，也可按「立即同步」。
4. 在另一台裝置開啟同一網址並登入相同 Google 帳號，檢查資料是否同步。

## 4. 本機測試
在本資料夾執行 `python -m http.server 8000`，再開啟 `http://localhost:8000`。本機 OAuth 測試需在 Firebase Authorized domains 加入 `localhost`。

## 驗證限制
目前只完成程式靜態語法與路徑檢查；Firebase OAuth、Firestore 雲端同步及 iOS／Windows 真機流程仍需在 Firebase 設定完成後實測。此版本未宣稱支援 Legado 完整書源規則系統。
