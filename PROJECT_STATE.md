# PROJECT_STATE.md — Anki for iPad PWA

## 1. 目前版本與環境
- **版本**：`v27`（`APP_VERSION = '27.0'`、`CACHE_NAME = 'anki-ipad-v27'`）
- **架構**：靜態 SPA + 預編譯核心 bundle（`assets/index-CDBUcjrH.js`，禁止重新格式化或更名）+ 外掛式功能模組（`assets/anki-*.js`）+ Express 伺服器（`server.js`，Port 3000）
- **部署**：HTTPS 靜態部署（Netlify / Vercel / GitHub Pages `.nojekyll` / `404.html` SPA fallback）或 `npm install && npm start`
- **驗證指令**：
  - `npm run precache`（動到預快取檔案後必跑；修改本檔 `PROJECT_STATE.md` **不需要**重跑也不 bump SW）
  - `npm test`（Node 單元測試 + 伺服器 + SW 預快取雜湊驗證）
  - `npm run test:e2e`（Playwright Chromium 實機端對端測試）
  - `npm run generate:fsrs-golden`（以 `ts-fsrs@6.0.1` 重建 FSRS-6 21 參數基準檔）

## 2. 開發協作守則（R1–R7 與 §8）
- **R1 模組優先**：新功能與 UI 一律實作於外部 `assets/anki-*.js` 模組，不主動修改核心 bundle。
- **R2 Bundle 補丁守則**：僅在外部模組無法達成且經使用者核准後，才以「唯一錨點字串替換」就地修補 `assets/index-CDBUcjrH.js`（替換前後驗證錨點唯一、執行 `node --check`、維持檔名、補回歸測試）。
- **R3 SW 原子更新**：動到任何預快取資源須 bump `CACHE_NAME` 並執行 `npm run precache`；install 階段採 `new Request(url, { cache: 'reload' })`、逐檔檢查 `response.ok`、失敗即清除半套快取。
- **R4 資料安全**：凡改動既有筆記／筆記類型／排程的操作，須「事前自動快照 + 單一 Dexie 交易 + 可 Undo」。
- **R5 避免整檔讀取 bundle**：不得整檔讀取或印出 `assets/index-CDBUcjrH.js`，僅限鎖定關鍵字小範圍檢查錨點。
- **R6 狀態文件紀律**：`PROJECT_STATE.md` 維持 ≤ 150 行、不納入 SW 預快取清單、更新本檔不 bump SW 版本。
- **R7 精簡回報（§8）**：回報不貼實作程式碼；測試輸出僅貼「測試名稱與總結行」；明確列出改動摘要、R2 提案、iPad 實測步驟與快取版本後停下。

## 3. 已完成進度
- **Phase 1（資料安全與匯入匯出）**：自動快照、Quota 防呆、`.apkg/.colpkg` 選取匯出、iPad Share Sheet（Q3 1 分鐘防過期）、SW 原子預快取與 SHA-256 雜湊檢查（Q2）、SPA 404 fallback。
- **R2 補丁 P4 / P1 / Q1**：修復 `Ai()` 含空白／URL 編碼／HTML entity 圖片檔名掃描；匯入時將條件牌組卡片還原回原牌組（`did/due/queue` 與一般匯入等價，`odid/did` 皆失聯移入「匯入的遺失卡片」）。
- **Phase 5（iPad 觸控與塗鴉板）**：viewport 解除縮放鎖定、iPad 16px 輸入框、100dvh、防誤觸手勢預設關閉（Q5）、Apple Pencil 塗鴉板存圖插入欄位（Q4 白底深色筆跡 + 顯示目標欄位 + Undo）、增量 `aria-label`（Q6）。
- **Order B（3.3 卡片編輯器，v24）**：1600px JPEG 0.85 / 保留透明 PNG 圖片壓縮、HTML 貼上清洗、擴充工具列（上下標／清單／顏色／連結／表格）、標籤自動補全。
- **Order D（2.2 FSRS-6 排程對齊，v25–v26）**：對齊 `ts-fsrs@6.0.1`（FSRS-6 21 參數，`enable_short_term = true`）全 5 項修正（D1–D5b），涵蓋排程器、優化器（<100 拒絕 / <1,000 警告）、模擬器／CMRR、重排（套用前顯示變動摘要 + 自動快照含 revlog），誤差 `< 1e-6`。
- **Order C（3.2 筆記類型與模板管理，v27）**：
  - **C1 欄位管理**：官方 Anki 屬性（`sortf`/`font`/`size`/`plainText`/`collapsed`/`description`/`excludeFromSearch`/`sticky`/`rtl`）、重排順序同步更新所有筆記 `flds`/`sfld`（單一交易 + 事前快照 + 單筆原子 Undo，通過 1,000 筆壓測）。
  - **C2 模板即時預覽**：直接呼叫複習頁同一渲染函式 `window.__ANKI_RENDER_CARD__`（零重寫），支援 Cloze、`{{type:}}`、`{{#...}}`/`{{^...}}`、`{{FrontSide}}`、範例資料與現有筆記切換。
  - **C3 內建 `Basic (optional reversed card)`**：官方 3 欄位／2 模板結構與條件生卡（`Add Reverse` 空白 1 張、填入 2 張），支援 `.apkg` round-trip。

## 4. 待辦與 Backlog
- **待使用者決策之 R2 Bundle 補丁提案（尚未套用）**：
  1. **C1 匯出／匯入欄位屬性與 `sortf`**：修補 `ji()`（匯出 models JSON）與 `Br()`（anki21/anki21b 匯入），讓 `sortf`/`font`/`size`/`plainText`/`collapsed`/`description`/`excludeFromSearch` 完整通過 `.apkg`/`.colpkg` round-trip（目前 IndexedDB 與 JSON 完整備份已 100% 保留）。
  2. **C4 `{{hint:欄位}}` 與 `{{tts 語言:欄位}}`**：修正 `ni()` 內 `{{hint:}}` XSS 跳脫與 `.hint` 樣式；修正 `{{tts}}` 的 `onclick` 被 DOMPurify `FORBID_ATTR` 移除導致無法點擊播放的缺陷，並支援 2 碼語言、`speed=` 與巢狀 filter。
- **後續階段（Order E 等，尚未實作）**：
  - `Ai()` 補齊 `<audio>`／`<video>`／`<source>`／CSS `url()`／底線開頭（`_`）媒體檔掃描。
  - 貼上遠端 `<img src="https://...">` 若 CORS 允許則轉存本機媒體，失敗保留並提示離線不可見。
  - 無透明度 PNG 截圖／圖表轉 JPEG 若省不到約 30% 容量則保留 PNG，避免小字壓縮雜訊。
  - `.colpkg` 匯出保留條件牌組與 `odid`/`odue`（目前一律還原為原牌組）。
  - P2 / P3（視 iPad 實測最大牌組記憶體表現再決定）。

## 5. 尚未於實機 iPad 驗證清單
- [ ] Phase 1 + Q1–Q6：Safari 加入主畫面 standalone、iPad Share Sheet 匯出超過 1 分鐘仍可分享、離線開啟、塗鴉板 Apple Pencil 白底深色存圖與 Undo。
- [ ] Order B（v24）：iPad 編輯器圖片壓縮、貼上 HTML 清洗、標籤自動補全。
- [ ] Order D（v26）：FSRS-6 實際複習間隔、凌晨 4 點換日判定、優化器重排預覽摘要與快照。
- [ ] Order C（v27）：欄位重排 + 屬性儲存 + Ctrl+Z 復原、模板即時預覽（Cloze/type-in/條件/現有筆記）、`Basic (optional reversed card)` 條件生卡與 `.apkg` 匯出入。

## 6. 已套用之 Bundle 補丁（`assets/index-CDBUcjrH.js`）
1. **P4（v23）`Ai()` 媒體引用正則**：
   - 替換舊正則 `r=/<img[^>]+src=["']?([^"'>\s]+)["']?[^>]*>/gi` → `r=/<img[^>]+src=(?:"([^"]+)"|'([^']+)'|([^"'>\s]+))[^>]*>/gi`，同時嘗試原樣、`decodeURIComponent`、HTML entity 解碼三種比對。
2. **P1 + Q1（v23–v24）`Br()` 條件牌組匯入還原與遺失牌組保護**：
   - SQL 查詢由不含 `odid/odue` 改為 `SELECT id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses, left, mod, flags, data, odid, odue FROM cards`。
   - 還原 `did←odid`（經 `deckIdMap` 對映）、`due←odue` 走 `computeDueFromApkgImport`、負 `queue` 維持原狀、`type 1/3` 依 `due>1e9?1:3` 區分；`odid` 與 `did` 皆無對應時放入「匯入的遺失卡片」並回報 `restoredFilteredCount` / `lostDeckCardCount`。
