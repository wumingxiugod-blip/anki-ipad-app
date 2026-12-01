# Anki for iPad Web (非官方 PWA v25) — 部署、iPad 安裝與同步設定指南

> **重要聲明**：本專案為非官方 Anki 相容 PWA 複刻版，與 Anki / AnkiMobile / AnkiWeb 無隸屬關係。瀏覽器本機儲存（IndexedDB / localStorage）非永久保證，請務必定期備份或啟用 Google Drive 個人同步。

---

## 1. HTTPS 部署方式（PWA 與離線功能必要條件）

Service Worker 與 iPad「加入主畫面」皆要求網站透過 **HTTPS** 提供服務：

- **Netlify**：直接拖曳專案根目錄（已內建 `_redirects` 處理 SPA 路由）。
- **Vercel / Cloudflare Pages**：直接部署靜態根目錄，設定 SPA fallback 至 `index.html`。
- **GitHub Pages**：專案根目錄已附 `.nojekyll`，推送即可啟用 HTTPS。
- **Node.js 伺服器（含本機／雲端容器）**：執行 `npm install && npm start` 啟動 `server.js`（預設監聽 `0.0.0.0:3000`）。

## 2. iPad / iPhone 安裝至主畫面

1. 使用 **Safari** 開啟已部署的 HTTPS 網址。
2. 等待首次載入完成（Service Worker `anki-ipad-v25` 會自動將核心程式、完整 20 個 KaTeX 數學字型與 SQLite WASM 預快取至本機）。
3. 點擊 Safari 工具列的 **分享按鈕** → 捲動並點選 **「加入主畫面」**。
4. 從主畫面啟動後即為全螢幕 `standalone` 模式，開啟飛航模式亦可正常複習與使用 FSRS-6 排程。

## 3. Google Drive 個人同步（取得免費 OAuth Web Client ID）

1. 前往 [Google Cloud Console](https://console.cloud.google.com/) 建立專案。
2. 至「API 和服務 → 程式庫」搜尋並啟用 **Google Drive API**。
3. 至「OAuth 同意畫面」選擇 External，填寫應用程式名稱，並在「測試使用者」加入你自己的 Gmail。
4. 至「憑證 → 建立憑證 → OAuth 用戶端 ID」選擇 **網頁應用程式**：
   - 在 **已授權的 JavaScript 來源** 貼上你的實際部署網址（可在 App 內「同步」視窗一鍵複製目前網域）。
   - 若於 iPad PWA 主畫面全螢幕模式使用重新導向授權，請同時將完整頁面網址加入 **已授權的重新導向 URI**（可在「同步」視窗一鍵複製）。
5. 將產生的 Client ID 貼入 App 內「同步」對話框，即可將牌組與媒體雙向增量同步至個人雲端硬碟的 `Anki-PWA-Sync` 資料夾。

## 4. 與官方 AnkiWeb / 桌面版資料互通

因 AnkiWeb 同步採官方私有協議，本非官方 PWA 不直接連線 AnkiWeb。建議採用以下安全橋接流程：
1. 在電腦版官方 Anki 完成與 AnkiWeb 的同步。
2. 選擇牌組 → **匯出** → 格式選 `Anki 牌組套件 (*.apkg)` 或 `Anki 集合套件 (*.colpkg)`，勾選「包含排程資訊」與「包含媒體」。
3. 在本 App 點擊「匯入檔案」載入 `.apkg` / `.colpkg`（支援 `collection.anki21b` zstd、`collection.anki21` 與 `collection.anki2`，保留排程、FSRS 狀態、牌組選項與媒體）。

## 5. 風險與限制說明

- **資料保存**：本 App 會在啟動時申請 `navigator.storage.persist()` 並於介面提供定期備份提醒與資料清空偵測；但若手動清除 Safari 網站資料或系統空間極度不足，本機資料仍可能被回收。請定期使用「備份防護 → 立即下載完整備份 (.json)」或 Google Drive 同步。
- **FSRS-6 優化器**：內建座標下降優化器（含 L2 正則化）供輕量本機訓練；若累積大量複習紀錄，建議於優化器內匯出 `revlog.csv` 交由官方 Python `fsrs-optimizer` 計算後，再將 21 項權重貼回套用。
- **附加元件**：瀏覽器環境無法執行桌面版 Python `.ankiaddon` 外掛；「附加元件」對話框提供內建 JS 模組開關（DOMPurify 安全消毒、KaTeX 數學渲染、FSRS 優化器、圖片遮擋編輯器、麥克風錄音等）。
- **條件牌組（Filtered Deck）匯出限制**：匯出 `.apkg` 或 `.colpkg` 時，目前會將條件牌組內的卡片拆回原牌組（還原其原本排程與所屬牌組），條件牌組本身與 `odid`／`odue` 暫不保留於匯出檔案中（已列入後續改善排程）。
- **已記入 E 組待辦（Backlog，尚未實作）**：
  - `Ai()` 媒體引用掃描補齊 `<audio>`／`<video>`／`<source>`／CSS `url()`／底線開頭（`_`）媒體檔。
  - 貼上帶遠端 `<img src="https://...">` 的內容時，若 CORS 允許則嘗試 `fetch` 轉存為本機媒體；失敗則保留標籤並提示「離線時看不到這張圖」。
  - 無透明度的 PNG 截圖或圖表，若轉 JPEG 省不到約 30% 容量，則保留 PNG 以避免小字出現壓縮雜訊。

---

## 6. 自動化測試與 Playwright E2E 驗證

本專案包含 Node 單元測試與真實瀏覽器（Chromium）端對端 round-trip 測試：

```bash
# 1. 安裝相依套件（含 devDependencies 內的 playwright / sql.js / jszip / ts-fsrs）
npm install

# 若於全新本機環境首次執行 E2E，請先下載 Chromium 核心：
npx playwright install chromium

# 2. 更新 Service Worker 預快取清單（動到 assets/ 或 sw.js 後務必執行）
npm run precache

# 2b. 重新由 ts-fsrs 產生 FSRS-6 21 參數 golden test 基準檔（tests/fixtures/fsrs6-golden.json）
npm run generate:fsrs-golden

# 3. 執行伺服器與模組單元測試（node:test）
npm test

# 4. 執行真實 Chromium E2E 測試（含 .apkg 含空白圖片檔名 round-trip、條件牌組還原、選取筆記匯出、非 ZIP 防呆、自動快照與 Phase 5 iPad 觸控／塗鴉板驗證）
npm run test:e2e
```

