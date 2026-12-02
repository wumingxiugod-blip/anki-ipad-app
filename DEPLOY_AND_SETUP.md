# Anki for iPad Web (非官方 PWA v27) — 部署、iPad 安裝與同步設定指南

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
2. 等待首次載入完成（Service Worker `anki-ipad-v27` 會自動將核心程式、完整 20 個 KaTeX 數學字型與 SQLite WASM 預快取至本機）。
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

## 5.5 版本說明（v26 — FSRS-6 排程公式對齊官方基準）

- **修正內容**：v26 將 App 內所有 FSRS-6 演算法副本（即時排程器、本機參數優化器、未來負載模擬器／CMRR、以及「依複習紀錄重新排程」）全面對齊官方 `ts-fsrs@6.0.1`（FSRS-6 21 參數，`enable_short_term = true`）：
  1. **成功與遺忘穩定度改用複習前難度 `D`**（修正過去誤用更新後 `nextD` 導致按 Hard 間隔偏短、按 Easy 間隔偏長、按 Again 穩定度偏低的偏差）。
  2. **難度均值回歸目標 `init_difficulty(4)` 不再提前截斷**（對使用自訂權重且 `w[7]` 較高的使用者影響最明顯）。
  3. **同日複習短期間隔公式**：按 Hard／Good／Easy（`g ≥ 2`）一律保證不降低同日穩定度（不論 `w[19]` 為何）；穩定度下限對齊官方 `S_MIN = 0.001`（上限 `S_MAX = 36500`）。
  4. **遺忘（Again）後穩定度上限**改為 `S / exp(w17·w18)`，與官方 `enable_short_term = true` 一致。
  5. **同日複習判定**改採學習日換日邏輯（`nextDayStartsAt`，預設凌晨 4 點）：跨 4 點換日前後的複習算不同日、23:00 與隔天 01:00 算同一個學習日。
- **對既有卡片的影響與建議**：
  - 升級至 v26 **不會**自動重算既有卡片的記憶狀態或到期日；所有新複習將即時套用修正後公式。
  - **若你先前曾在 v25 或更早版本執行過 FSRS 參數優化**，因舊版評估器受上述公式差異影響，**建議於 v26 開啟「FSRS-6 參數優化器」重新優化一次權重**。
  - 若希望依既有 `revlog` 以修正後的公式重新計算既有複習卡的穩定度與到期日，可手動點擊優化器內的「🔄 依目前權重重新排程現有卡片」（套用前會先顯示到期日變動張數與最大天數差摘要，並自動建立含 `revlog` 的本機快照備份）。

## 5.6 版本說明（v27 — Order C 筆記類型與模板管理）

- **C1 欄位管理**：支援調整欄位順序、設定排序欄位（`sortf`）與官方 Anki 欄位屬性（`font`、`size`、`plainText`、`collapsed`、`description`、`excludeFromSearch`、`sticky`、`rtl`）。重排或變更欄位時會先建立本機快照，並於單一交易內同步更新該筆記類型下所有筆記的 `flds` 與 `sfld`，支援單一步驟完整 Undo／Redo。
- **C2 模板即時預覽**：卡片模板編輯器直接呼叫與複習畫面相同的核心渲染函式（`window.__ANKI_RENDER_CARD__`），即時預覽正面／背面，完整支援 Cloze、`{{type:}}`、`{{#欄位}}`／`{{^欄位}}`、`{{FrontSide}}`，並可切換範例資料或任意現有筆記。
- **C3 內建 `Basic (optional reversed card)`**：內建官方 3 欄位（`Front`、`Back`、`Add Reverse`）與 2 張條件模板，`Add Reverse` 空白只產生 1 張卡、填入後產生 2 張卡，且 `.apkg` 匯出入維持相同結構。
- **待核准 R2 補丁**：`.apkg`／`.colpkg` 匯出與匯入之擴充欄位屬性與 `sortf` 保留（目前本機與 JSON 完整備份已完整保留），以及 `{{hint:}}`／`{{tts}}` 核心渲染器修補，詳見 `PROJECT_STATE.md`。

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

