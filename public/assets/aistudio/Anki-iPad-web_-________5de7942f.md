# Anki iPad Web 版（PWA）— 現況盤點與補完任務交接文件

> 交接對象：負責補完此專案的 AI／開發者
> 來源產物：`anki-ipad-app-dist (5).zip`（僅含建置後產物 dist，**無原始碼**）
> 盤點日期：2026-11-28
> 盤點方式：解壓後逐檔檢視 + 對主 bundle 做引用比對，以下「已驗證」項均出自實際檔案內容。

---

## 一、這是什麼

一個**已建置完成的網頁版 Anki 複刻（PWA）**，不是原生 iPad App、也不是官方 Anki 程式碼。
技術棧（已驗證）：React（Rolldown-Vite 建置）+ Tailwind CSS v4.3.3 + sql.js（SQLite WASM）+ 內嵌純 JS zstd 解壓 + IndexedDB 儲存 + Service Worker 離線快取。

### 檔案清單（19 檔，全部存在、無斷引用）

```
.nojekyll / _redirects（/* /index.html 200，SPA 託管用）
favicon.svg / icons.svg
index.html / manifest.json / sw.js
sql-wasm.wasm（658 KB，根目錄）
assets/
  index-CDBUcjrH.js（812 KB，主 bundle）
  index-5vqCJfDA.css（94 KB，Tailwind）
  sql-wasm-DfANybxk.wasm（658 KB，與根目錄重複）
  anki-profiles.js        多使用者設定檔
  anki-preferences.js     偏好設定
  anki-tools-dialogs.js   工具對話框
  anki-power-features.js  進階功能
  anki-browser-menus.js   卡片瀏覽器選單
  anki-complete-suite.js  含 FSRS-5 排程器實作
  anki-gdrive-sync.js     Google Drive 同步
  anki-native-theme.css   原生風格主題
```

### 已驗證具備的功能

- `.apkg` 匯入/匯出，支援新版 zstd 壓縮牌組（magic bytes `28 B5 2F FD` 偵測後走內嵌 zstd 解壓）。
- 排程：主 bundle 內建 SM-2；`anki-complete-suite.js` 另實作 **FSRS-5**（含完整 19 權重預設值、DECAY=-0.5、FACTOR=19/81），透過 `window.__ANKI_FSRS_SCHEDULE__` / `__ANKI_FSRS_COMMIT__` 掛鉤**優先於 SM-2 生效**。FSRS 狀態存 `localStorage`（key：`anki_ipad_fsrs_state_v1`）。
- 多設定檔、牌組選項、卡片瀏覽器、自訂學習、克漏字/鍵入答案卡、TTS（`speechSynthesis`）、統計、深色模式。
- Service Worker：stale-while-revalidate，跳過 `.apkg` 快取，cache 版本 `anki-ipad-v16`。
- 主 bundle 引用的所有資源（`./sql-wasm.wasm`、`sw.js`、各 CSS/JS）**均存在於包內**，無缺檔。

---

## 二、缺什麼（依優先級）

### P0 — 不補就無法在 iPad 上正常使用

| # | 缺漏 | 現況證據 | 要做的補完 |
|---|------|---------|-----------|
| 1 | **HTTPS 部署** | 包內只有 dist，`_redirects` 為 Netlify 格式；PWA/Service Worker 必須 HTTPS | 部署到靜態託管（Netlify/Vercel/GitHub Pages 等），或附本地 HTTPS 測試方案。iPad 端流程：Safari 開啟 → 分享 → 加入主畫面 |
| 2 | **iOS 圖示（PNG）** | `manifest.json` icons 只有 `favicon.svg`（SVG）；`index.html` 的 `apple-touch-icon` 也指向 SVG。**iOS 不支援 SVG 主畫面圖示** | 產出 180×180 `apple-touch-icon.png`（`index.html` 改指向它）＋ manifest 補 192×192、512×512 PNG（建議含 maskable） |
| 3 | **資料遺失風險防護** | 牌組存 IndexedDB、FSRS 狀態存 localStorage。iOS Safari 對久未使用的網站（約 7 天）可能自動清除網站資料；使用者清 Safari 資料也會全清 | ① 呼叫 `navigator.storage.persist()` 申請持久化；② 加入「自動定期匯出 .apkg 備份」與醒目的備份提醒；③ 啟動時偵測資料被清空並引導還原 |

### P1 — 功能完整性缺口（與官方 Anki 的主要差距）

| # | 缺漏 | 現況證據 | 要做的補完 |
|---|------|---------|-----------|
| 4 | **Google Drive 同步的 OAuth Client ID** | `anki-gdrive-sync.js` 只有空白輸入框（placeholder 示例），無內建 Client ID、無申請說明 | 附 Google Cloud Console 申請步驟文件（OAuth 同意畫面＋Web 用戶端＋授權來源填部署網域），或部署者預填自己的 Client ID |
| 5 | **FSRS 個人化參數優化器** | 只有固定預設權重 `W`，無 optimizer | 實作依複習歷史（revlog）訓練/優化 FSRS 權重的功能；至少提供「匯出 revlog 供外部優化後匯入權重」的替代路徑 |
| 6 | **Service Worker 預快取** | `sw.js` 僅 runtime 快取，無 install 時 precache 清單 → 首次必須連網，且核心檔案未保證全部入快取 | install 階段 precache 全部 19 檔（約 2.4 MB），確保一次載入後完整離線 |
| 7 | **無 AnkiWeb 官方同步** | 全程式僅 Google Drive + .apkg 匯出入；`ankiweb.net` 字樣只是外連連結 | ⚠️ 難度極高：AnkiWeb 同步為官方私有協議（且新版同步端點需官方帳號 hkey）。**不建議自行逆向**；如需要，評估以官方 Anki 桌面版做橋接（桌面同步 AnkiWeb → 匯出 .apkg → 本 App 匯入）並寫明限制 |
| 8 | **無附加元件（add-on）系統** | 「附加元件」選單僅 `window.open('https://ankiweb.net/shared/addons')` | Python add-on 生態無法在瀏覽器重現。可選：定義輕量 JS 外掛 API；或明確標示不支援，避免誤導 |

### P2 — 打磨項

| # | 缺漏 | 說明 |
|---|------|------|
| 9 | 無範例牌組 | 包內無任何 `.apkg`，首次開啟是空的；建議附一個小型示範牌組 |
| 10 | 重複的 WASM | 根目錄 `sql-wasm.wasm` 與 `assets/sql-wasm-DfANybxk.wasm` 內容重複（各 658 KB），可整併省流量 |
| 11 | 外部 CDN fallback | 主 bundle 內含 `cdnjs.cloudflare.com/.../sql-wasm.wasm` 與 jsdelivr 的 fallback URL；離線環境應確保永遠命中本地檔案 |
| 12 | 版號標示易誤導 | 介面標「24.06.3 (Web & iPad Edition)」係模仿官方版號，與官方程式碼無關；建議改成自有版本命名並註明非官方 |
| 13 | 無原始碼 | 只有 minified dist。**若要改 P1 級功能（FSRS optimizer、SW precache 之外的深度改動），建議向使用者索取原始碼專案**；否則只能以「外掛腳本 + 改 index.html/sw.js/manifest」方式補丁 |

---

## 三、介面功能盤點（逐畫面，已從程式碼字串與實作驗證）

### 3.1 主畫面／牌組列表
- 牌組清單：新卡／學習中／待複習計數，母子階層牌組（`::` 路徑），母牌組可合併全部子牌組待複習卡片一起學，或僅學本層。
- 建立／重新命名／刪除牌組、調整階層路徑（子牌組自動跟著更新）、重設牌組進度。
- 牌組說明：**僅建立時可輸入純文字**；匯入 .apkg 時 description 一律設空字串（不承接官方牌組說明）。
- 頂部功能：同步、統計、瀏覽、新增卡片、更多選單；使用者設定檔切換（多 profile）。
- 深色／淺色模式；桌面標準版與 iPhone 輕量版兩種介面切換。
- 內建示範牌組（英檢單字、日語會話、醫學生化），附「快速起步範本」一鍵套用。

### 3.2 學習／複習頁
- 翻面：空白鍵／Enter／點擊卡片；「反白標記模式」避免選字誤翻。
- 回答按鈕：重來／困難／良好／簡單，顯示各按鈕下次間隔預覽；FSRS 優先、SM-2 保底。
- 鍵入答案卡：翻面時逐字元比對差異標示。
- 音訊：`[sound:...]` 解析為播放按鈕、自動播放（可關）、重播快捷鍵。
- TTS 朗讀（瀏覽器 speechSynthesis）。
- 卡片操作：編輯此卡、旗標（7 色）、標記 marked、擱置／解除、推遲（Bury）、刪除此卡、設定到期日、重設進度、更多選單。
- 自訂學習：提前複習／遺忘卡／自訂強制複習全部卡片。
- 計時器（顯示答案時停止，可設定）、每日工作量上限。
- **iPad 專屬**：四向滑動手勢、9 宮格點擊區（可開關）、藍牙遊戲手把支援、手寫塗鴉板。
- 完成頁：本次學習成果（張數、耗時、答對率）。

### 3.3 新增／編輯卡片
- 筆記類型：基本問答、雙向翻轉（自動產兩張卡）、克漏字、鍵入答案、多欄位自訂範本（如醫學生化卡：題目/答案/解析/臨床要點/記憶口訣）。
- 欄位管理：自由增減欄位、排序、主要欄位設定。
- 富文字工具：粗體／斜體／底線、字型色彩、插入克漏字、插入正面內容、答案分隔線。
- 媒體：上傳圖片（可拖曳／貼上截圖）、上傳音訊，存入本機 IndexedDB。
- 標籤（空格分隔）、目標牌組選擇、儲存並繼續新增（快速連續新增）。
- 卡片範本編輯器：正面／背面 HTML＋共用 CSS、即時預覽、複製範本、範本管理對話框。

### 3.4 卡片瀏覽器（Browse）
- 搜尋：`deck:` 等語法、側邊欄篩選器（牌組樹／標籤／卡片狀態／旗標／全部狀態）、已儲存搜尋。
- 卡片／筆記模式切換、排序欄位、側邊欄寬度拖曳、全螢幕、編輯器縮放。
- 批次操作：加入／移除標籤、切換標記、更改牌組、設定到期日、重置、擱置、推遲、刪除筆記、建立複本、建立篩選牌組。
- 尋找重複項目、尋找與取代、管理筆記類型、卡片資訊、預覽卡片（獨立預覽視窗）。
- 復原／重做（更新筆記、重置卡片）。
- 完整桌面版選單結構：檔案／編輯／檢視／前往／工具／說明，含快捷鍵總覽。

### 3.5 統計
- 基礎：今日張數／耗時、答對率、未來複習數量（到期預測）、年曆／上週／月／年切換、累積與平均（含未學日／實際學習日兩種口径）。
- 卡片狀態分佈：新卡／學習中／未熟練 Young／熟練 Mature、輕鬆度與間隔中位數。
- **進階統計**（power-features 實作）：True Retention 真實保留率、26 週 SVG 熱力圖、間隔分佈、24 小時分時成功率、連續學習天數 streak、回答按鈕次數統計。
- 可看單一牌組或全集合統計。

### 3.6 工具／偏好設定
- 檢查資料庫（索引健全檢查）、檢查媒體檔（實際掃描 IndexedDB＋刪除未使用媒體）。
- 附加元件對話框：**僅外連官網連結清單，非真正 add-on 系統**。
- 圖片遮蔽（Image Occlusion）：**只有「對位引擎」修補顯示**（.io-inner 百分比框對位），**沒有建立遮擋卡的編輯器**。
- 偏好設定：牌組選項（FSRS 開關／每日上限／學習步驟／計時器）、音訊自動播放、手勢／塗鴉板／手把設定、備份提醒。
- 匯入：.apkg（含 zstd）、純文字 CSV/TSV；匯出：單一牌組或全部 .apkg（可選是否含媒體／排程）、全庫無損 .zip 備份、iPad 原生分享面板／AirDrop。
- Google Drive 同步（需自備 Client ID）；檢查更新（僅比對版號字串）。

---

## 四、介面上真正還缺的（對照官方 Anki 桌面版／AnkiMobile）

| # | 缺口 | 嚴重度 | 說明 |
|---|------|--------|------|
| U1 | **數學／LaTeX 渲染** | 高 | 全程式無 MathJax/KaTeX，也無 `[latex]`/`[$]` 標籤處理。model 雖存 latexPre/latexPost 欄位但只是資料，不渲染。**數理牌組會直接顯示原始碼** |
| U2 | **圖片遮擋編輯器** | 高 | 只能「顯示」別人做好的 IO 卡（對位修補），不能在 App 內拉框建立遮擋卡 |
| U3 | **錄音功能** | 中 | 無 getUserMedia/MediaRecorder，只能上傳現成音訊檔；官方可直接麥克風錄音附加到欄位 |
| U4 | **牌組說明渲染** | 中 | 官方牌組說明支援 HTML/Markdown 並在牌組頁顯示；此版匯入時直接丟棄 description，建立時輸入的也只是純文字欄位 |
| U5 | **FSRS 參數優化介面** | 中 | 牌組選項只有 FSRS 開關，無「依複習歷史優化權重」按鈕與目標保留率設定 |
| U6 | **篩選牌組的完整選項** | 中 | 有「建立篩選牌組」入口，但未見官方的多搜尋條件組、reschedule 開關、步驟自訂等完整對話框（需原始碼確認深度） |
| U7 | **匯出 .colpkg 全集合包** | 低 | 全庫備份是自訂 .zip JSON 格式，非官方 .colpkg；官方 Anki 無法直接匯入此備份（單牌組 .apkg 可互通） |
| U8 | **卡片瀏覽器預覽的音訊自動播放／重播鍵完整行為** | 低 | 預覽有獨立視窗，但與桌面版逐項快捷鍵行為不完全一致（細節需實測） |
| U9 | **HTML 消毒** | 安全 | 未見 DOMPurify 或等效 sanitize；匯入的 .apkg 卡片 HTML 直接渲染。建議補 DOMPurify，防惡意牌組 XSS |
| U10 | **無障礙與 iPad 動態字體** | 低 | 有字體大小調整，但未見系統動態字級跟隨、VoiceOver 標註 |

> 註：擱置、推遲（Bury）、旗標、標記、leech 處理、尋找重複、尋找取代、設定到期日、重置卡片、自訂學習、熱力圖統計等官方核心操作**都已實作**，不要再列入缺漏。

---

## 五、給補完 AI 的執行建議

1. **無原始碼前提下的可行路線**：P0 全部可做（新增 PNG、改 `index.html`/`manifest.json`、重寫 `sw.js` 加 precache、新增一支 `persistence.js` 掛到 `index.html`）。P1 的 #4 寫文件即可；#5/#7/#8 需要原始碼或明確降級為替代方案。
2. **修改 dist 的紀律**：改動 `index.html` 引用的檔案後，同步遞增 `sw.js` 的 `CACHE_NAME`（目前 `anki-ipad-v16`），否則舊快取不會失效。
3. **驗收標準**：
   - [ ] iPad Safari 加入主畫面後圖示為 PNG 設計圖、全螢幕 standalone 啟動。
   - [ ] 首次載入後開飛航模式，重啟 App 仍可完整使用（含匯入 .apkg、背卡、FSRS 排程）。
   - [ ] 匯入官方 Anki 匯出的 zstd 壓縮 .apkg 成功且進度保留。
   - [ ] 有可見的備份機制與資料遺失防護。
   - [ ] Google Drive 同步按文件設定 Client ID 後可用（或明確停用並說明）。
4. **不要做的事**：不要逆向 AnkiWeb 私有同步協議；不要宣稱與官方 Anki 排程 100% 一致；不要移除 SM-2 fallback（FSRS 掛鉤失效時它是保底的）。

---

## 四、風險與限制（务必保留在交付說明中）

- 本專案為非官方複刻，與 Anki/AnkiMobile/AnkiWeb 無隸屬關係。
- 瀏覽器儲存（IndexedDB/localStorage）非永久保證，**備份是資料安全的最後防線**。
- FSRS-5 為固定預設權重，效果與官方「個人化優化後的 FSRS」有差距。
- 無原始碼時，對 minified bundle（812 KB 單檔）做內部修改風險高，優先採外掛補丁。