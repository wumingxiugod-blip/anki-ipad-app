# Anki iPad PWA：尚未完成的功能（給下一個 AI）

> 對照 GitHub `main`（`wumingxiugod-blip/anki-ipad-app`），檢查日期 2026-11-29。
> 這不是功能許願清單。每一項都是讀過目前程式後仍缺、或「畫面有開關但排程／渲染沒有用到」的缺口。
> **不要重做下面「已有」的項目，也不要把 Google Drive 換成 AnkiWeb。**

## 怎麼改

- 核心 UI 在壓縮過的 `assets/index-CDBUcjrH.js`（React bundle）。排程、搜尋、同步、匯出的可測邏輯在 `assets/anki-*.js`，由 `window.__ANKI_*` 接到 bundle。
- 改行為時優先改 `assets/anki-*.js`，並讓 bundle 真的呼叫對應 hook。只改對話框文案不算完成。
- 單測：`node --test tests/enhancements.test.js`。新行為要加測試。沒有瀏覽器端對端測試；不要把單測通過寫成「已在 iPad 驗證」。
- 官方對照：<https://docs.ankiweb.net/>（studying、browsing、searching、editing、deck-options、filtered-decks、importing、exporting、stats、syncing）。

## 已有，不要重做

牌組／筆記／卡片／克漏字、FSRS-5 評分與學習步驟、SM-2 後備、leech、每日新卡／複習上限、learn-ahead、日切、兄弟卡擱置（新卡與複習）、篩選牌組（`odid`/`odue`）、自訂學習、卡片瀏覽器（卡片／筆記模式、預覽、找尋取代、改筆記類型、重排、設到期日、忘記、重複項）、搜尋器（括號、AND/OR、否定、萬用字元、欄位、`deck:`/`tag:`/`note:`/`card:`/`is:`/`flag:`/`prop:ivl|reps|lapses|ease|due`、`added:`/`edited:`/`re:`）、圖片遮擋（矩形／橢圓／多邊形、Hide All 與 Hide One）、麥克風錄音、Undo/Redo（Dexie hook）、檢查資料庫與檢查媒體、自動備份輪替、`.apkg` 匯入（含 `anki21b`）、純文字／CSV 匯出、Google Drive（墓碑、媒體 hash、分頁清單）、進階統計（熱力圖、30 天預測、真實保留率）、離線 KaTeX／mhchem、多設定檔。

刻意不做：AnkiWeb／自架同步協議、執行 Python `.ankiaddon`、Qt 視訊驅動、Svelte 編輯器開關。這些在偏好設定裡已標成桌面版專屬，保持停用即可。

## P0 — 排程開關沒有接到佇列

`assets/anki-power-features.js` 的牌組選項有這些欄位，但 `assets/anki-complete-suite.js` 的 `buildStudyQueue` **沒有讀它們**。佇列永遠是：學習中 → 複習（依 `revPerDay`）→ 新卡。

| 選項 | 現況 | 要做成 |
|---|---|---|
| `newReviewOrder`：`mix` / `new_first` / `review_first` | 畫面有，佇列忽略 | 三種順序都要改變實際抽卡順序；`mix` 要交錯，不是永遠複習在前 |
| `buryInterdaySiblings` | 畫面有，佇列忽略 | 跨日學習兄弟卡（queue 3）當天不與同筆記其他卡一起出現 |
| `newIgnoreReviewLimit` | 畫面有，佇列忽略 | 勾選時新卡不受複習上限影響 |
| `reviewsPerDay` | 與 `revPerDay` 並存，佇列只用 `revPerDay` | 對齊桌面版：一個「每日複習上限」；不要兩個數字各算各的 |
| `newGatherOrder`、`reviewSortOrder`、`insertionOrder` | 只在預設物件，沒有 UI，也沒進佇列 | 補 UI，並讓新卡收集／排序、複習排序（到期、隨機、間隔等）真的生效 |

驗收：用 `buildStudyQueue` 固定同一組卡片，三種 `newReviewOrder` 產生不同 id 序列；跨日兄弟卡在開關開啟時被排除；單測覆蓋。改完後確認複習頁走的是 `__ANKI_BUILD_STUDY_QUEUE__`，不是 bundle 裡另一套排序。

## P0 — `{{type:欄位}}` 不會變成輸入框

筆記類型範本字串裡有 `{{type:答案 (Answer)}}`（`index-CDBUcjrH.js`），渲染路徑沒有 type-answer。牌組若靠「打字作答」會只看到模板原文或空白。

要做：複習正面把 `{{type:Field}}` 畫成輸入框；翻面比對（忽略大小寫與首尾空白，並標示差異）；Enter 不應在未作答時直接當 Good。加單測或可從 `anki-complete-suite.js` 匯出的純函式。

## P0 — Google Drive 衝突仍是整筆覆蓋

`mergeCollectionWithTombstones`（`anki-gdrive-sync.js`）在兩邊都改過時只記衝突，然後整筆取 `mod` 較新的一方。筆記欄位不會合併，使用者也不能選留哪一邊。媒體與墓碑、分頁不要重寫。

要做：

- 筆記至少做到欄位級合併：只改過的欄位保留，兩邊改同一欄位才算衝突。
- 衝突要有選擇 UI（留本機／留雲端／逐欄），不能只靠「清除紀錄」。
- 授權是 `google.accounts.oauth2.initTokenClient` 彈窗，token 只在記憶體。iPad「加入主畫面」常擋彈窗與第三方 cookie。改成 iOS standalone 可用的授權（整頁 redirect 或使用者可完成的流程），並在說明寫清限制。
- `uploadFile` 用 multipart。Drive multipart 上限約 5MB。更大的音訊／圖片要走 resumable upload，失敗要顯示檔名，不要整批中斷後假裝成功。
- 驗收仍須兩份瀏覽器設定檔、虛構牌組實測。單測不能代替登入後的傳輸。

不要改同步目標，不要接 AnkiWeb。

## P1 — 和目前桌面版 FSRS 不一致

程式與 UI 寫死 **FSRS-5、19 個權重**（`anki-fsrs-optimizer.js`、牌組選項文案）。2025 起桌面版 Anki 使用 **FSRS-6（21 個參數）**，另有 Easy Days、建議保留率、FSRS 模擬器。本機優化器是座標下降，不是官方 `fsrs-rs`。

要做（先讀官方 deck options，不要只改版號文字）：

- 排程與權重長度對齊目前桌面版（含短時記憶項）。舊的 19 權重要能遷到新長度，不能把使用者權重截斷。
- 匯出的 `.apkg` 仍只靠 `revlog` 讓桌面版重算；在優化器說明維持這句，除非 sqlite 裡真的寫入 FSRS memory state。
- 缺的桌面項目擇一實作或在牌組選項標「未實作」：Easy Days、依保留率模擬未來負載、建議最低保留率。不要留一個沒有作用的按鈕。

驗收：同一張卡、同一評分、同一時間、同一權重，和桌面版（或官方 fsrs crate）的下一間隔誤差要寫在註解或測試裡。對不上就標限制，不要宣稱相容。

## P1 — 匯出還不是桌面版 25 的集合檔

- 匯入會讀 `collection.anki21b` / `anki21` / `anki2`。
- 匯出（`index-CDBUcjrH.js` 的 APKG 產生器）一律寫 **`collection.anki2`**。`anki-export-tools.js` 只把副檔名改成 `.colpkg`。
- CSV 匯入（`anki-complete-suite.js` 約 `cardsPut`）每個筆記只建 **`ord: 0` 一張卡**。多卡片模板與克漏字序號會丟。

要做：

- `.colpkg` 寫桌面版仍接受的 collection（優先 `collection.anki21b` + zstd；若做不到，UI 改成「舊版 anki2 集合」，不要寫「25.x 無損」）。
- 用桌面版匯出的 `.apkg`／`.colpkg` 來回：牌組名、筆記欄位、卡片數、due、revlog、媒體檔名要一致。FSRS S/D 若只在 JSON／Drive，匯出對話框要寫明。
- CSV／純文字匯入要依筆記類型產生全部模板卡，克漏字依 `{{cN::}}` 產生對應 ord。

## P1 — 搜尋語法還缺桌面版常用項

`evalSingleTerm` 已有的前綴不要重寫。尚未處理、目前會落成「當普通字」或直接 false 的：

- `introduced:N`（第一次變成複習卡的天數）
- `rated:天數:評分`（例如 `rated:1:1` 只代表 Again；現在 `rated:` 只看天數）
- `prop:s`、`prop:d`、`prop:r`（FSRS 穩定度、難度、可提取性）
- `mid:`、`is:buried-sibling`、`is:buried-manually`
- `dupe:`（或接到現有 `findDuplicateNoteGroups`，並在語法錯誤時走現有 `validateAnkiSearch`，不要靜默當全文）

不支援的前綴應回傳語法錯誤（現有 parser 已會對壞掉的 `re:`／`prop:` 報錯）。

## P1 — 編輯

偏好設定把「貼上轉 PNG」「貼上去掉格式」標成未套用（`anki-preferences.js`）。新增卡片是純文字欄位。

要做其中一項即可，另一項維持明確停用：

- 貼上圖片時寫入媒體庫並插入 `<img>`，可選轉成 PNG。
- 貼上時可選去掉 HTML。
- 克漏字按鈕（包成下一個 `{{cN::}}`）與粗體／斜體，作用在目前欄位。
- 欄位 `sticky` 在「繼續新增」時保留上一張的值（匯入已讀 `sticky`，新增流程沒有用）。

## P2 — 可晚做

- 統計沒有匯出圖（PNG/PDF）。桌面版可以存圖。
- 牌組選項沒有 Anki 的 custom scheduling 腳本。瀏覽器不能跑 Python add-on；若要做，只允許受限 JS，並寫明和 `.ankiaddon` 不同。
- `findFileInFolder` 沒有處理分頁；媒體清單主路徑已有 `nextPageToken`，這個查單檔的查詢也要。

## 完成定義

1. `node --test tests/enhancements.test.js` 通過，且新缺口有對應測試。
2. P0 三項（佇列開關、打字作答、Drive 衝突／大檔／iPad 授權）有程式路徑，不是文案。
3. 沒有把已完成模組整段替換，也沒有新增 AnkiWeb 同步。
4. 若某項決定不做，UI 維持停用說明，不要留會讓人以為已生效的開關。
