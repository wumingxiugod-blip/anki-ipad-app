# anki-ipad-app：功能缺口檢查與修復指令

- 對象：Google AI Studio（請照這份文件檢查並修改專案）
- Repo：https://github.com/wumingxiugod-blip/anki-ipad-app（main，10 commits）
- 專案性質：非官方 Anki 相容 PWA，目標是 iPad Safari「加入主畫面」使用（DEPLOY_AND_SETUP.md 標為 v21）
- 文件日期：2026-11-30

## 一眼看完：最可能缺少、影響最大的 5 項

1. **1.1 匯出 `.apkg` / `.colpkg`**：DEPLOY 文件只描述「匯入」，iPad 上的進度回不了桌面版 Anki
2. **1.2 自動快照與還原**：目前只有手動 JSON 備份與提醒
3. **1.4 版本顯示與更新提示**：iPad 主畫面 PWA 很容易卡在舊版
4. **3.1 卡片瀏覽器與搜尋語法**：文件完全沒提到
5. **3.2 筆記類型與模板管理**：文件完全沒提到

---

## 0. 給執行 AI 的規則（先讀）

你的任務是**補齊缺少的功能**，不是重寫專案。

1. **先檢查，後修改。** 第一次回覆只輸出 §4 的檢查表，這一輪不要改任何程式碼。
2. **每個「✅ 已有」都要附上實作位置**（檔案＋函式或元件名稱）。找不到就標 ❌，不要憑印象回答。
3. 檢查表交出後，**一次只做一個 Phase**（§5）。每個 Phase 結束時：跑測試、列出改動的檔案、給我手動驗證步驟，然後停下來等我說繼續。
4. **不得破壞既有資料。** 任何改動都不能讓使用者已存在的 IndexedDB／localStorage 資料遺失或打不開；schema 變動要有版本化 migration。
5. **維持離線可用。** 新增的依賴、WASM、字型都要進 Service Worker precache；每次發佈都要 bump SW 快取版本（目前是 `anki-ipad-v21`），否則 iPad 會一直載入舊版。
6. **目標環境是 iPadOS 17+ 的 Safari 與「加入主畫面」的 standalone PWA。** 用到 Safari 不支援或行為不同的 API 時，要有 fallback。
7. **不要手改 `assets/` 裡壓縮過的 bundle。** 改原始碼後重新 build 再輸出。如果這個專案內沒有原始碼、只有 build 產物，請先告訴我，不要硬改 bundle。
8. 沒有把握的 Anki 行為，不要自己發明規則；以官方 Anki 的行為為準，並在程式註解寫出你對照的行為。

## 1. 目前已知狀態

這份清單依據 repo 的檔案結構與 DEPLOY_AND_SETUP.md 的自述，**沒有逐行讀過程式碼**。所以 §5 每項都標了狀態：「文件未提及」不等於「一定沒有」，請你在程式碼裡核實。

**repo 內容**
- 根目錄是 build 產物：`assets/`、`index.html`、`sw.js`、`manifest.json`、`_redirects`、`.nojekyll`、icons（`apple-touch-icon.png`、`pwa-192x192.png`、`pwa-512x512.png`、`pwa-maskable-512x512.png`）
- 另有 `package.json`、`bun.lock`（可能用 bun；DEPLOY 文件寫的是 npm）、`server.js` ＋ `server.test.js`、`tests/`、`metadata.json`、`public/assets/aistudio/`（看起來是從 AI Studio 匯出的專案）
- 根目錄列表裡沒看到 `src/`（原始碼可能只存在 AI Studio 專案內 → 見規則 7）

**DEPLOY_AND_SETUP.md 聲稱已實作**
- FSRS-6 排程；內建座標下降優化器（含 L2 正則化），可匯出 `revlog.csv`、貼回 21 項權重
- 匯入 `.apkg` / `.colpkg`（`collection.anki21b` zstd、`collection.anki21`、`collection.anki2`），保留排程、FSRS 狀態、牌組選項、媒體
- Google Drive 個人同步（使用者貼自己的 OAuth Client ID；牌組＋媒體雙向增量；`Anki-PWA-Sync` 資料夾）
- 備份：下載完整 `.json`、備份提醒、資料清空偵測、啟動時 `navigator.storage.persist()`
- Service Worker 預快取核心程式、20 個 KaTeX 字型、SQLite WASM；離線可複習
- 內建模組：DOMPurify、KaTeX、FSRS 優化器、圖片遮擋編輯器、麥克風錄音

**文件明說不做**
- 直連 AnkiWeb（私有協議）；`.ankiaddon` Python 外掛

## 2. 狀態圖例

- 🟢 文件聲稱已有 → 只需**驗證品質**（能跑、邊界情況、iPad 實測）
- 🟡 文件未提及 → **先查程式碼，缺就補**
- ⚪ 非目標，不要做（見 §6）

## 3. 優先順序理由

1. 資料不能丟（備份、還原、更新機制）
2. 能跟官方 Anki 來回（尤其是匯出）
3. 日常複習與整理卡片會用到的 Anki 核心功能
4. iPad 專屬體驗
5. 同步、效能、測試、安全

## 4. 第一次回覆的格式（不改程式）

對 §5 的**每個編號**輸出一列：

| 編號 | 功能 | 狀態（✅完整／🟡部分／❌缺少） | 實作位置（檔案:函式） | 備註或發現的問題 |
|---|---|---|---|---|

表格後面接：
- 現有測試（`tests/`、`server.test.js`）的執行結果，當作 baseline
- 你發現但不在 §5 的明顯 bug
- 你建議的 Phase 順序調整（如有，說明理由）

---

## 5. 缺口清單

### Phase 1：資料安全與 Anki 互通

**1.1 匯出 `.apkg` / `.colpkg`** 🟡（DEPLOY 文件只描述匯入，是「桌面 → App」單向）
iPad 上累積的複習進度要回到桌面版 Anki，只能靠匯出。
- [ ] 可匯出：整個集合／單一牌組（含子牌組）／選取的筆記
- [ ] 選項：包含排程資訊、牌組選項、媒體、tag
- [ ] 官方 Anki 桌面版能匯入；GUID 相同的筆記是「更新」而不是重複；排程、FSRS 狀態（stability／difficulty）、複習紀錄、牌組選項都保留
- [ ] 媒體檔名與 `media` 對映表正確（含中文、空白、特殊字元）
- [ ] 自動測試 round-trip：匯入官方 `.apkg` → 匯出 → 再匯入，筆記／卡片／revlog 數量與欄位內容一致
- 提示：先做相容性最高的舊格式 `.apkg`（`collection.anki2` ＋ `media` JSON ＋ 數字檔名媒體，zip），再考慮新格式。iPad standalone 模式下 `<a download>` 可能不好用，改用 `navigator.canShare({files})` ＋ `navigator.share({files})` 存到「檔案」。

**1.2 自動快照與還原** 🟢有 JSON 備份與提醒／🟡其餘
- [ ] 破壞性操作前自動建立快照（IndexedDB，保留最近 N 份，可設定）：匯入（尤其 `.colpkg` 取代整個集合）、刪除牌組／筆記類型、尋找取代、Check Database
- [ ] 設定頁有還原點清單（時間、卡片數、大小）＋一鍵還原
- [ ] 完整備份包含媒體；還原後卡片、排程、revlog、牌組選項、設定一致
- [ ] 資料庫打不開或損壞時：不覆蓋任何資料，顯示救援畫面（匯出原始資料、還原最近快照）

**1.3 匯入正確性與大檔穩定** 🟢聲稱支援格式，品質待驗證
- [ ] 重複匯入同一牌組以 GUID 合併（更新而非重複），並可選「保留較新／覆蓋／略過」
- [ ] 含 Filtered Deck 的 `.colpkg`：正確處理 `odid`／`odue`，卡片不遺失、到期日不錯亂
- [ ] 官方內建筆記類型（Basic、Basic reversed、Basic optional reversed、Basic type-in、Cloze、Image Occlusion）匯入後都能正常複習
- [ ] 大檔（例如 200 MB 以上含媒體）：顯示進度、可取消；不要把整個 zip 一次載入記憶體（串流或分批寫入 IndexedDB／OPFS）；記憶體不足時以錯誤訊息收場，不要白屏
- [ ] 匯入是交易式的：失敗不留下半套資料
- [ ] 實機確認 iOS 檔案選擇器能選到 `.apkg`／`.colpkg`（自訂副檔名可能被 `accept` 擋掉，必要時放寬）

**1.4 版本與更新機制** 🟡
- [ ] 設定頁顯示 App 版本、SW 快取版本、build 時間
- [ ] 偵測到新版 SW 時顯示「有新版本，點此更新」；另有「清除快取並重新載入」
- [ ] `sw.js` 的 precache 清單由 build 自動產生；`activate` 時清掉舊快取
- [ ] 部署：`sw.js` 不可被長快取（`Cache-Control: no-cache`）、`.wasm` 的 MIME 為 `application/wasm`（`server.js` 也要設）；重新整理深層路徑不 404（GitHub Pages 沒有 `_redirects`，若用 path routing 需 `404.html` 或改 hash routing）
- [ ] 部署在 `/<repo>/` 子路徑時，`manifest.json` 的 `start_url`、`scope` 與資源路徑仍正確

### Phase 2：排程與複習核心

**2.1 牌組選項完整度** 🟡（文件只說「保留牌組選項」）
- [ ] 預設組（presets）可指派給牌組，可套用到子牌組
- [ ] 每日上限：新卡／複習，牌組層級覆蓋與「只限今天」
- [ ] 學習步驟、重學步驟、畢業間隔、簡單間隔
- [ ] 新卡收集／排序方式、新卡與複習的混合順序
- [ ] Leech：門檻與動作（只加 tag／暫停卡片）
- [ ] 埋藏同胞（新卡／複習／跨日學習）
- [ ] 最大間隔；非 FSRS 模式另有起始 ease、easy bonus、interval modifier、hard interval、新間隔
- [ ] FSRS：目標保留率、參數、優化、「變更時重排」、忽略此日期前的複習紀錄
- [ ] 全域：換日時間（Next day starts at，預設 4 點）、learn ahead 上限
- [ ] 可選：Easy Days、Load Balancer
- [ ] 驗收：改選項後今日佇列立即反映；匯出再匯入後選項保留；有單元測試（今日新卡數、學習步驟 → 到期時間）

**2.2 排程正確性驗證** 🟢聲稱 FSRS-6
- [ ] golden tests：同一串評分序列，S／D／R 與下次間隔和官方 ts-fsrs（FSRS-6、21 參數）一致
- [ ] 優化器：在 ≥1,000 筆複習紀錄的測試集上，優化後 log-loss 不比預設參數差；樣本太少時拒絕優化並提示
- [ ] 換日與時區：4 點換日、跨時區旅行
- [ ] 分鐘級學習中卡片在 App 關閉再開啟後的到期判定

**2.3 復原與卡片資訊** 🟡
- [ ] 多步 Undo／Redo：評分、編輯、暫停、埋藏、刪除、移動牌組、批次操作（快捷鍵 `Z`）
- [ ] Card Info：建立時間、首次／最近複習、reps、lapses、到期、間隔、ease 或 FSRS 的 S／D／R、完整複習紀錄

**2.4 音訊、TTS、媒體** 🟢有錄音／🟡其餘
- [ ] `[sound:檔名]` 播放、自動播放、重播（`R`）、播放速度
- [ ] TTS（Web Speech API），支援 `{{tts 語言:欄位}}` 一類的模板語法
- [ ] iOS 需要使用者手勢才能解鎖音訊：在第一次點擊（開始複習／顯示答案）時解鎖，後續自動播放才可靠
- [ ] 影片、GIF、SVG 顯示；媒體檢查（找出未使用與遺失的檔案）、清除未使用媒體
- [ ] 錄音格式在 iOS Safari 可播放，匯出後桌面 Anki 也能播放

### Phase 3：內容管理

**3.1 卡片瀏覽器與搜尋語法** 🟡
- [ ] 列表可切換「卡片／筆記」模式，可選欄位、排序；虛擬捲動（10 萬張卡不卡）
- [ ] 搜尋語法（子集即可）：空白＝AND、`or`、`-` 否定、括號、引號；`deck:` `tag:` `note:` `card:` `is:new|learn|review|due|suspended|buried` `flag:` `added:` `edited:` `rated:` `introduced:` `prop:ivl|due|ease|lapses|reps|s|d|r` `欄位名:內容` `re:` `dupe:`；萬用字元 `*`、`_`
- [ ] 批次操作：改牌組、加／移除 tag、旗標、標記、暫停／解除、埋藏、重新定位新卡、設定到期日（`0`、`3-7`、結尾 `!` 同時改間隔）、重置（Forget）、刪除、匯出所選
- [ ] 預覽與編輯面板、Card Info
- [ ] 尋找與取代（含 regex、限定欄位／選取範圍）、尋找重複、清除未使用 tag、Empty Cards、Check Database
- [ ] 驗收：至少 20 組搜尋語法測試（含邊界）；批次操作可 Undo

**3.2 筆記類型與模板管理** 🟡
- [ ] 新增／複製／重新命名／刪除筆記類型；欄位增刪、改順序、排序欄位、sticky、字型／字級、預設 HTML 編輯
- [ ] 卡片模板編輯（正面／背面／CSS）＋即時預覽
- [ ] 模板語法：`{{欄位}}` `{{FrontSide}}` `{{type:欄位}}` `{{cloze:欄位}}` `{{hint:欄位}}` `{{text:欄位}}` `{{#欄位}}…{{/欄位}}` `{{^欄位}}…{{/欄位}}` `{{Tags}}` `{{Deck}}` `{{Subdeck}}` `{{Card}}` `{{Type}}`
- [ ] 內建類型：Basic、Basic (and reversed card)、Basic (optional reversed card)、Basic (type in the answer)、Cloze、Image Occlusion
- [ ] 變更筆記類型（欄位／模板對映）
- [ ] 驗收：改模板後卡片的新增／空卡行為與 Anki 一致；匯出後官方 Anki 顯示正常

**3.3 編輯器** 🟡
- [ ] 新增卡片畫面：牌組、筆記類型、tag 自動完成、重複偵測、sticky 欄位
- [ ] 富文字：粗體／斜體／底線、上下標、清單、顏色、連結、表格、HTML 原始碼模式
- [ ] Cloze 快捷（含「同編號／下一編號」）
- [ ] 貼上或選取圖片（剪貼簿／相簿／拍照）→ 自動壓縮縮放後存為媒體；貼上時清除外來格式，只保留安全 HTML
- [ ] 數學式：`\( \)`、`\[ \]`、`[$]…[/$]`、`[$$]…[/$$]`；`[latex]…[/latex]` 以 KaTeX 退化渲染
- [ ] 編輯預覽與複習畫面的渲染一致；經 DOMPurify 後仍保留必要樣式

**3.4 文字匯入／匯出（TSV／CSV）** 🟡
- [ ] 匯入：分隔符、欄位對映、牌組／筆記類型／tag 欄、重複處理（更新／保留／新增）、允許 HTML
- [ ] 匯出：筆記或卡片的純文字，可選含 HTML、tag、牌組、筆記類型、GUID

### Phase 4：統計與進階學習

**4.1 統計頁** 🟡
- [ ] 今日、未來到期預測、日曆熱度圖、複習次數與時間、卡片數量（新／學習／複習／暫停／埋藏）、間隔分布、Ease／Difficulty 分布、每小時、答題按鈕、新增、真實保留率
- [ ] FSRS 模式：Stability／Retrievability／Difficulty 分布
- [ ] 可依牌組／搜尋條件與時間範圍篩選
- [ ] 驗收：同一份資料的「今日」數字與官方 Anki 抽樣一致

**4.2 Filtered Deck 與 Custom Study** 🟡
- [ ] 建立條件牌組（搜尋＋上限＋排序＋是否重排）
- [ ] Custom Study：提高今日新卡／複習上限、複習已忘記的卡片（最近 N 天）、提前複習、預覽新卡、依卡片狀態或 tag 學習
- [ ] 卡片進出條件牌組時 `odid`／`odue` 處理正確，回原牌組後排程不錯亂

### Phase 5：iPad 專屬體驗

**5.1 Apple Pencil** 🟡（對標 AnkiMobile 的 Apple Pencil 繪圖）
- [ ] 複習時有手寫板／塗鴉層（可清除、復原、換色與粗細），不影響卡片排程
- [ ] 可畫圖後存成圖片加進欄位
- [ ] Pointer Events（`pointerType==='pen'`）＋ `touch-action: none`；Pencil 作畫時忽略手掌誤觸（`pointerType==='touch'`）

**5.2 外接鍵盤快捷鍵** 🟡
- [ ] 對齊 Anki 桌面：`Space`／`Enter` 顯示答案、`1`–`4` 評分、`Z` 復原、`E` 編輯、`*` 標記、`-` 埋藏卡片、`=` 埋藏筆記、`@` 暫停卡片、`!` 暫停筆記、`Ctrl+1`…`7` 旗標、`R` 重播音訊
- [ ] 設定頁有快捷鍵說明

**5.3 版面** 🟡
- [ ] 橫直向、分割檢視、Stage Manager 視窗縮放都可用
- [ ] `viewport-fit=cover` ＋ safe-area；用 `100dvh`；輸入框字級 ≥16px（避免 iOS 聚焦時自動放大）；避免雙擊縮放與頁面橡皮筋捲動影響複習

**5.4 手勢、外觀與無障礙** 🟡
- [ ] 滑動評分（可設定、可關閉）
- [ ] 深色／淺色／自動；字級調整
- [ ] VoiceOver 標籤、`prefers-reduced-motion`

（通知／App 徽章：iOS Web Push 需要伺服器，本專案無後端，列為低優先，這一輪不做。）

### Phase 6：同步、效能、測試、安全

**6.1 Google Drive 同步可靠性** 🟢聲稱已有，品質待驗證
- [ ] Access token 過期（約 1 小時）時靜默續期；standalone 模式彈窗被擋時有 redirect 備援
- [ ] 同步狀態列：最後成功時間、進行中、失敗原因；手動「以雲端為準／以本機為準」
- [ ] 衝突策略寫清楚：筆記以較新的修改時間為準；revlog 以 id 取聯集（複習紀錄不可遺失）；刪除用 tombstone；牌組選項與設定的衝突規則
- [ ] 媒體以 hash 做增量；大量檔案時節流並對 429／rateLimit 退避
- [ ] iOS 沒有 Background Sync：在開啟、回到前景（`visibilitychange`）、評分 N 次後觸發
- [ ] 驗收：兩台裝置離線各自複習後同步，revlog 不遺失、不重複

**6.2 效能與儲存** 🟡
- [ ] 啟動時間與評分延遲（目標 <100 ms）在 5 萬張卡的集合上可接受
- [ ] 匯入、優化器、搜尋在 Web Worker 執行，不卡 UI
- [ ] 持久化策略：交易＋節流寫入，避免每次評分都序列化整個資料庫
- [ ] 設定頁顯示 `navigator.storage.estimate()`，快滿時警告

**6.3 測試與 CI** 🟡
- [ ] 先跑一次現有 `tests/`、`server.test.js` 當 baseline；新功能都要附測試，不得讓既有測試變紅
- [ ] 加入 1.1 的 round-trip 測試與 2.2 的 golden tests；建議用 Playwright（WebKit、iPad 視窗尺寸）做 smoke test
- [ ] GitHub Actions：test → build → 部署；檢查 SW 快取版本有 bump
- [ ] AI Studio 內無法執行的測試，請把指令與預期輸出寫在回報裡，我在本機跑

**6.4 安全與相容** 🟡
- [ ] DOMPurify 會移除卡片內 `<script>`：匯入含腳本的牌組時提示「部分互動不會運作」，不要靜默壞掉
- [ ] CSP 只放行必要來源（自己、Google API／GIS）；repo 不放任何密鑰；OAuth Client ID 只存在使用者本機
- [ ] 刪除牌組／筆記／筆記類型要二次確認並可 Undo

### Phase 7：文件

- [ ] 更新 `DEPLOY_AND_SETUP.md`：版本號、匯出流程、已知限制、iPad 實機測試清單

---

## 6. 非目標（不要做）

- 直連 AnkiWeb 同步（私有協議，且瀏覽器有 CORS 限制）
- `.ankiaddon` Python 外掛
- 上架 App Store

## 7. 每個 Phase 結束後的 iPad 實機驗收

- [ ] 從 Safari 開啟 → 加入主畫面 → 從主畫面啟動（standalone）
- [ ] 飛航模式下開啟並複習 10 張卡，關閉 App 再開，進度還在
- [ ] 部署新版後，主畫面 App 能收到更新提示並更新成功
- [ ] 匯入一份官方 `.apkg` → 複習幾張 → 匯出 → 在桌面 Anki 匯入，進度正確
- [ ] 橫向／直向切換、外接鍵盤、Apple Pencil 各操作一次
- [ ] 完全關閉 Safari 與重開機後，資料仍在

## 8. 每個 Phase 的回報格式

1. 完成項目（對應 §5 編號）
2. 改動的檔案清單
3. 測試結果（新增＋既有）
4. 手動驗證步驟（我在 iPad 上怎麼確認）
5. 已知未完成或風險
6. 新的 SW 快取版本號
