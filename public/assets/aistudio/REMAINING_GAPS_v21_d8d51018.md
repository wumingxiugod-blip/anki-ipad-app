# Anki iPad PWA：v20 驗收後剩餘缺口與待修項目（給下一個 AI）

> 對照 GitHub `main`（`wumingxiugod-blip/anki-ipad-app`，commit `85deb420a47657194463dbdc99e6c98e7da0a381`，2026-11-29）。
> 目標不是打掉重寫 v20 已完成模組，而是解決 **「輔助模組寫了但主程式 bundle 沒接線／邏輯互打」、「會損壞匯出或編輯資料的實質 Bug」**，以及補齊與 **Anki 桌面版（<https://docs.ankiweb.net/>）** 及真實瀏覽器／iPad 運作之間的斷裂。

---

## 開發原則與範圍邊界

1. **測試與驗收不要失真**：
   - 目前執行 `node --test tests/enhancements.test.js` 共 **30 項測試**（而非 31 項）皆通過，但這些單元測試只在 Node 環境下以純資料／mock `fetch` 驗證 `assets/anki-*.js` 的獨立函式，**未覆蓋 `assets/index-CDBUcjrH.js`（React bundle）的 DOM 互動、IndexedDB 來回寫入與實機 OAuth 傳輸**。
   - 目前執行 `node --test server.test.js` 在含點號的父目錄（例如 `.gemini/...`）會失敗（`GET /` 回傳 `404`，因 Express `res.sendFile` 底層 `send` 預設 `dotfiles: 'ignore'`）。
2. **保留並沿用已完成架構，不要整段重寫**：
   - 保留 `assets/anki-complete-suite.js`（`DEFAULT_W` 21 參數、`migrateWeightsToFsrs6`、`applyEasyDays`、`buildStudyQueue`、`lexAnkiSearch` / `parseAnkiSearch` / `evalSingleTerm`、`compareTypeAnswer`、`buildCsvImportCards`、`computeAdvancedStats` / `openAdvancedStatsModal`）、`assets/anki-fsrs-optimizer.js`、`assets/anki-gdrive-sync.js`（3-way merge、resumable upload、paginated query、OAuth redirect helpers、tombstones）、`assets/anki-power-features.js`、`assets/anki-profile-store.js`、`assets/anki-browser-menus.js`、`assets/anki-tools-dialogs.js`、`assets/anki-io-studio.js`、`assets/anki-undo-manager.js`、`assets/anki-persistence.js`、`assets/anki-preferences.js`。
3. **維持既定刻意不做項目**：
   - 不做 AnkiWeb／自架 Sync Server 同步協議。
   - 不實作 Python `.ankiaddon` 執行環境、Qt 視訊驅動與 Svelte 編輯器切換開關。

---

## P0 — 實質 Bug 與跨模組規則分裂（會導致資料損壞或設定失效）

### 1. `.apkg` / `.colpkg` 匯出寫入錯誤 `revlog` 欄位，且遺失 `flags`、`sticky` 與排程設定
- **現況問題**：
  - `assets/index-CDBUcjrH.js` 的匯出函式 `ji`（`__ANKI_EXPORT_APKG__`）寫入 `revlog` 時：
    `INSERT INTO revlog VALUES (?, ?, -1, ?, ?, ?, ?, ?, 1)` 傳入 `[t.id || Date.now(), t.cardId, t.rating, t.newIvl, t.lastIvl, t.newFactor, t.reviewedAt || _]`。
    1. 第 1 欄 `id`（在 Anki SQLite 中為主鍵且代表**審查完成的毫秒時間戳**）誤填了本機 Dexie 自增流水號 `t.id`（`1, 2, 3...`），會被桌面版視為 1970 年紀錄並產生主鍵衝突，亦影響桌面版依時間序重算 FSRS。
    2. 第 8 欄 `time`（單題作答耗時毫秒數）誤填為 `t.reviewedAt || _`，而非作答耗時（如 `t.timeSpentMs`）。
    3. 第 9 欄 `type` 寫死為 `1`（review），未區分 `0`（learn）、`1`（review）、`2`（relearn）、`3`（filtered/cram）。
  - `ji` 寫入 `cards` 時執行 `INSERT INTO cards VALUES (?, ?, ?, ?, ?, -1, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, '')`，把 `flags` 寫死成 **`0`**，匯出後所有卡片標旗都會遺失。
  - `ji` 產生 `models` 時把欄位 **`sticky` 寫死為 `!1`（`false`）**，即使匯入端有讀 `sticky`，匯出時仍會清空。
  - `ji` 將 `col.crt` 與 `computeDueForApkgExport(e, _)` 都以匯出當下的 `_ = Math.floor(Date.now() / 1e3)` 計算。
  - `assets/anki-profile-store.js` 的 `buildDconfFromDeckOptions` / `extractDeckOptionsFromDconf`：
    - 第 166 行只讀寫 `desiredRetention: Number(o.desiredRetention || 0.90)`，**忽略 `o.fsrsRetention`**。
    - 第 135–136 行使用 `autoplayAudio` 與 `showAnswerTimer`，和 `assets/anki-power-features.js` 的 `dontPlayAudioAuto`、`showOnScreenTimer` 命名與布林語意未對齊。
    - 尚未在 `dconf` 中保存與還原 v20 新增選項：`newReviewOrder`、`newIgnoreReviewLimit`、`buryInterdaySiblings`、`newGatherOrder`、`newSortOrder`、`reviewSortOrder`、`insertionOrder`、`easyDays`、`fsrsWeights`。
- **要做成**：
  1. 修正 `ji` 的 `revlog` 欄位映射：`id` 使用審查時間戳（ms，並避免同一毫秒主鍵重複）、`time` 使用作答耗時（ms，設有合理上限）、`type` 依實際學習狀態寫入 `0/1/2/3`。
  2. 匯出保留每張卡的真實 `flags` 與每個欄位的 `sticky`。
  3. 統一 `anki-profile-store.js` 與 `anki-power-features.js` 的欄位鍵名（`fsrsRetention` / `desiredRetention`、`dontPlayAudioAuto` / `autoplayAudio`、`showOnScreenTimer` / `showAnswerTimer`）並在 `dconf` 完整來回序列化 v20 牌組設定。
  4. 新增「匯出 → 清空或新建 Profile → 再匯入」的 round-trip 測試，驗證 `due`、`ivl`、`flags`、`sticky`、`revlog` 與牌組設定無偏移。

### 2. 卡片瀏覽器（Browser `mi`）編輯欄位會洗掉 HTML，且模式切換與工具列按鈕為空殼
- **現況問題（`assets/index-CDBUcjrH.js` 中 `mi`）**：
  - 右側欄位編輯 `<textarea>` 綁定 `value: Qr(n)`、`onChange: e => ue(t, e.target.value)`，而 `Qr(e)` 透過 `t.innerHTML = e; return t.textContent` 剝除 HTML 標籤，再經 `ue` → `Jn(K.note.id, n)` 覆蓋寫回資料庫。使用者只要在瀏覽器改一個字，該欄位原本的 `<img>`、`<br>`、粗體／底線／顏色或 Cloze 格式標記就會被洗成純文字而遺失。
  - 工具列四顆按鈕（`title='粗體'`、`title='斜體'`、`title='底線'`、`title='附加檔案'`）沒有綁定 `onClick`。
  - state `m`（`'card' | 'note'` 模式切換）在篩選 `se` 與排序 `ce` 中皆未被讀取，切換成「筆記模式」時列表不會依筆記去重合併。
  - 狀態欄僅判斷 `t.queue === -1 ? '已擱置' : t.queue === -2 && '已推遲'`，將 `-1`（Suspended）誤稱為「已擱置」且漏判 `-3`（手動推遲）。
- **要做成**：
  1. 改寫 `mi` 右側編輯器：保留原始欄位 HTML（提供可編輯 HTML／安全富文本模式切換，停止經 `Qr()` 單向剝離後寫回資料庫）。
  2. 接通「粗體／斜體／底線／附加檔案」按鈕的實際功能（針對選取文字包裹標籤、將圖片／音訊存進媒體庫並插入對應標記）。
  3. 讓 state `m === 'note'` 真正生效（依 `noteId` 分組呈現筆記列，並調整對應批次操作目標）。
  4. 統一狀態名稱：`-1` 顯示「已停用（Suspended）」、`-2` 顯示「已推遲（兄弟卡）」、`-3` 顯示「已推遲（手動）」。

### 3. 新增卡片（`Bi`）剪貼簿雙重貼上、多筆記類型 `sticky` 錯串，且忽略「預設牌組行為」
- **現況問題**：
  - `assets/index-CDBUcjrH.js` 中 `Bi` 的 `<textarea>` 已有 `onPaste` 呼叫 `re(r, t)`（`Pn`），但 `assets/anki-power-features.js` 第 1072 行全域 `paste` 監聽器未檢查 `if (ev.defaultPrevented) return;`，可能造成一次貼上觸發兩次處理。
  - `enhanceCardEditorFields`（`assets/anki-power-features.js` 第 1142–1230 行）以 DOM 欄位序號 `idx` 與正則 `/基本|填空|Basic|Cloze|輸入|反轉/i` 推測筆記類型，把狀態寫成跨類型共用的 `idx:${idx}`，未與各筆記類型的 `model.flds[i].sticky` 連動，切換筆記類型會彼此蓋掉。
  - `Bi` 選預設牌組時只看既有 ID 或 `r[0].id`，未讀取偏好設定 `defaultDeckBehavior`。
- **要做成**：
  1. 在 `anki-power-features.js` 全域 `paste` 監聽補上 `if (ev.defaultPrevented) return;` 並確認與 `Bi` 的單一處理管線協調，避免圖片重複寫入媒體庫或重複插入 `<img>`。
  2. Sticky 狀態改以 `modelId + fieldOrd`（或 `modelId + fieldName`）與 `model.flds[i].sticky` 雙向綁定，在新增卡片與關閉重開後仍維持真實 Sticky 行為。
  3. 讓 `Bi` 實作 `prefs.defaultDeckBehavior`（「跟隨當前選中牌組」vs「記住上次新增使用的牌組」）。

### 4. 同步與備份還原寫錯偏好設定 LocalStorage Key（靜默失效）
- **現況問題**：
  - `assets/anki-preferences.js`（第 4 行）定義 `PREF_KEY = 'anki_ipad_preferences_v1'`。
  - 但 `assets/anki-gdrive-sync.js`（第 933 行）與 `assets/anki-persistence.js`（第 265 行）在寫回還原或合併後的偏好設定時，寫進了 **`anki_ipad_prefs_v1`**。
- **要做成**：
  - 統一由單一共用常量／API（如 `PREF_KEY = 'anki_ipad_preferences_v1'` 或 `window.__ANKI_PREFS_API__.save(...)`）讀寫與套用；若偵測到舊錯鍵 `anki_ipad_prefs_v1` 殘留資料則遷移後清除，並加測試驗證備份還原與 Drive 同步後重載偏好設定確實生效。

### 5. 推遲（Bury）`queue: -2 / -3` 定義互打、兄弟卡擱置未落庫，且首頁計數與學習卡重排脫節
- **現況問題**：
  - **推遲 `queue` 值不統一**：
    - `assets/anki-power-features.js` 第 718、721 行 `buryCardOrNote` 寫 `{ queue: -3, buriedBy: 'manual' }`。
    - `assets/anki-browser-menus.js` 第 1075 行「切換推遲 (Bury)」寫 `{ queue: -2 }`（無 `buriedBy`）。
    - `assets/anki-power-features.js` 第 851 行 `unburyAllCards` 只查 `queue === -2`，第 864 行 `openSuspendedFlaggedDialog` 只列 `queue === -1 || queue === -2`——兩者都漏掉 `queue === -3`，導致手動推遲的卡在「解除全部推遲」與管理介面中消失。
  - **兄弟卡擱置只在記憶體佇列生效**：`assets/index-CDBUcjrH.js` 中複習器 `Ti` 的評分函式 `L(r)` 不會把同筆記其餘兄弟卡寫回 `{ queue: -2, buriedBy: 'sibling' }`（當開啟新卡／複習／跨日兄弟卡擱置時）。若中途離開複習頁面、切換牌組或重開 App，兄弟卡仍會再跳出。
  - **跨日切解除與原始 `queue` 還原**：推遲前需保存原本的 `queue`（與必要時的 `due`），否則無法在日切自動解除推遲或按下 Unbury 時正確區分新卡（`0`）、複習卡（`2`）與跨日學習卡（`3`）。
  - **學習中卡片重排與首頁計數差異**：`Ti` 遇到 `Again` 或 `queue: 1 / 3` 時固定 `n.push(t)` 塞到整個 session 最後端，未依卡片 `due` 時間與 `learnAheadLimit` 穿插回來；而首頁 `Ln` / `Rn` 計算藍／紅／綠張數也未套用 `newIgnoreReviewLimit`、兄弟卡扣除與 `buryInterdaySiblings`。
- **要做成**：
  1. 全面統一規範：`-2`（`buriedBy: 'sibling'`）＝系統兄弟卡推遲（`is:buried-sibling`）；`-3`（`buriedBy: 'manual'`）＝手動推遲（`is:buried-manually`）；`is:buried`、`unburyAllCards`、管理視窗與日切解推遲邏輯同時涵蓋 `-2` 與 `-3`，並保存／還原推遲前原始 `queue`。
  2. `Ti` 評分後依牌組設定即時將同筆記兄弟卡寫入 `-2`（`buriedBy: 'sibling'`）。
  3. 讓 `Ti` 依據學習卡真實 `due` 時間與 `learnAheadLimit` 插入目前佇列合適位置，並讓首頁 `Ln` / `Rn` 與 `buildStudyQueue` 共用一致的待學張數／兄弟卡估算。

---

## P1 — v20 遺留半成品、桌面版對齊與實機整合

### 1. `{{type:欄位}}` 需真正接回 `compareTypeAnswer`、支援多欄位並配合 `spaceEnterAnswers`
- **現況問題（`assets/index-CDBUcjrH.js`）**：
  - `ni` 渲染 `{{type:...}}` 時仍走既有 `Xr(...)`，**從未呼叫 `window.__ANKI_COMPARE_TYPE_ANSWER__`**；`tests/enhancements.test.js` 第 898 行的保護測試也沒有傳入 `DOMPurify`，僅跑過 `fallbackSanitizeHtml`。
  - `ni` 內有明確阻擋第二個比對欄位的邏輯：`let c = a !== void 0 && a.includes('anki-type-comparison'); ... if (c) return ''; c = !0;`，同卡出現多個 `{{type:}}` 時會吞掉後續欄位。
  - `Ti` 監聽鍵盤時寫死 `Space` 翻面／評 Good，且尚未讀寫 `prefs.spaceEnterAnswers`。
- **要做成**：
  1. 讓 `ni` 改呼叫 `window.__ANKI_COMPARE_TYPE_ANSWER__`，並移除單卡僅限一個 `{{type:}}` 的硬限制（以獨立欄位鍵管理多欄輸入）。
  2. 焦點位於 `#typeans` 等打字輸入框時，空白鍵應輸入空白字元而非直接觸發翻面／評 Good；同時把 `prefs.spaceEnterAnswers` 接到 `Ti` 鍵盤處理。
  3. 新增實際載入 `assets/vendor/purify.min.js`（DOMPurify）搭配 `sanitizeCardHtml` 與 `compareTypeAnswer` 的測試，確保 `<input id="typeans">` 與 diff HTML 不被清除。

### 2. `.colpkg` 匯入／匯出入口統一，並修正匯入強制重排錯誤參數
- **現況問題（`assets/index-CDBUcjrH.js`）**：
  - 匯出雖已支援 `.colpkg`，但主匯入函式 `Ei` 仍拒收非 `.apkg`／`.zip` 副檔名，匯出的 `.colpkg` 無法直接再匯入回來。
  - `Br` 雖判斷 `l = c.includes('notetypes') && c.includes('decks')`，但只讀 `decks` 的 `id, name`（`description` 寫死 `''`），只讀 `col.dconf`（**未讀現代 `anki21b` 的 `deck_config` 表**），且**未解碼 `cards.data` 內的 FSRS 記憶狀態（`s`、`d`、`dr` 等）**。
  - **`Br` 呼叫 `rescheduleCardsWithFsrs` 參數順序錯置**：在約 `Br` 匯入收尾處呼叫 `window.__ANKI_FSRS_OPTIMIZER__.rescheduleCardsWithFsrs(cardsToPut, _, w, 0.9, Math.floor(Date.now() / 1e3))`，第 5 參數原本是 **`maxInterval`**（最大間隔天數）、第 6 參數才是 `nowSec`，結果把當前 Epoch 秒數當作 `maxInterval`、漏傳 `nowSec` 且寫死保留率 `0.9`；另外匯入外部牌組不該未詢問就自動覆寫原有排程。
- **要做成**：
  1. 讓 `Ei` 接受 `.colpkg`（並依需要區分「合併牌組」與「整份集合覆蓋」警告）。
  2. `Br` 補齊對 `deck_config` 與 `cards.data`（JSON／protobuf FSRS 狀態）及 `decks.description` 的解析；修正 `rescheduleCardsWithFsrs` 呼叫參數順序，且改為僅在使用者勾選重排時才執行。
  3. 若暫不實作 zstd + protobuf 的完整 `collection.anki21b` 寫入，必須在 `.apkg` / `.colpkg` 匯出對話框與文件中明確寫出「匯出格式為 `collection.anki21` + `collection.anki2`，不含 `cards.data` 內嵌 FSRS 狀態（桌面版匯入後依 `revlog` 重算）」。

### 3. FSRS-6 數學修正、真正讀取卡片狀態的負載模擬／CMRR 與舊文案清理
- **現況問題**：
  - **`nextForgetS` 缺少 `min(S_Fail, S)` 上限約束**：`assets/anki-complete-suite.js`（第 248–251 行）與 `assets/anki-fsrs-optimizer.js`（第 175、439 行）未將遺忘後穩定度與遺忘前 `s` 取 `Math.min(s, ...)`，可能出現按 Again 後穩定度反而超過原本 `s` 的異常。
  - **負載模擬器與 CMRR 實為線性近似假曲線**：`assets/anki-fsrs-optimizer.js` 第 274–356 行 `simulateFsrsWorkload` 把卡片推進 `activeCards`（第 303、322 行）卻從未讀取該陣列，而在第 341 行直接用 `expectedMemorized = Math.round(introduced * (0.5 + 0.5 * ret))` 估算記憶量；因此 `computeRecommendedRetention`（CMRR）與模擬圖表並沒有隨使用者的 21 項權重 `W`（含 `w[20]` 遺忘曲線衰減指數）與現有卡片 `(S, D)` 狀態變化。
  - **多處檔案仍顯示過時 `FSRS-5` / `19 項權重` / `SM-2` / `v17` / `v19`**：包含 `index.html`（第 11、13 行）、`manifest.json`（第 5 行）、`DEPLOY_AND_SETUP.md`、`assets/anki-persistence.js`（第 602, 609, 681, 756, 768, 804, 1005 行）、`assets/anki-tools-dialogs.js`（第 438–440 行）、`assets/index-CDBUcjrH.js`（`Bi` 副標題「SM-2 排程」與 `Kr`「v17.0 / FSRS-5」）。
- **要做成**：
  1. 在所有 FSRS-6 `nextForgetS` 實作補上 `Math.min(s, ...)` 上限，並參照官方 `open-spaced-repetition/fsrs-rs` FSRS-6（21 權重）測試向量建立精度比對單測，註明與官方輸出的誤差範圍。
  2. 改寫 `simulateFsrsWorkload` 與 `computeRecommendedRetention`：逐日模擬真實／抽樣卡片群的 `R(t, S)`（使用 FSRS-6 `w[20]` 次方公式）、復習次數、學習時間成本與遺忘再學成本，使模擬曲線與 CMRR 真正隨權重 `W` 與卡片記憶狀態改變。
  3. 同步更新上述所有檔案與對話框的過時版本／演算法標示。

### 4. 篩選牌組查詢上下文對齊與補齊桌面版剩餘搜尋語法
- **現況問題**：
  - `assets/anki-tools-dialogs.js`（第 279 行 `buildFilteredDeckPlan`）呼叫搜尋函式時只傳 `{ card: cd, note: nt, model: ..., deckName: ... }`，**漏傳 `reviewLogs`、`fsrs`、`duplicateNoteIds`、`duplicateNoteIdsByField`**，導致建立篩選牌組時 `rated:`、`introduced:`、`prop:s/d/r`、`dupe:` 都無法正確命中卡片。
  - `assets/anki-complete-suite.js` 的 `lexAnkiSearch`（第 884 行）中 `prop:` 正則僅支援 `>=|<=|>|<|=`，**缺少 `!=`**，也尚未支援 `prop:rated`（如 `prop:rated=0`、`prop:rated=-1`）、`w:`（單字邊界）、`nc:`（忽略重音符號）、`tag:re:` 與 `deck:re:`。
- **要做成**：
  1. 抽取並共用同一套 search context 組裝函式給瀏覽器搜尋與 `buildFilteredDeckPlan`，讓所有新語法在篩選牌組一樣有效。
  2. 補齊 `prop:...!=...` 與上述常用前綴（`prop:rated`、`w:`、`nc:`、`tag:re:`、`deck:re:`），維持對未知／無效前綴明確報錯而非靜默降級全文。

### 5. 複習畫面 Undo/Redo 即時同步、`Z` 快速復原與偏好設定未生效開關處理
- **現況問題**：
  - `Ti`（複習器）沒有監聽 `anki:db-changed`，在背景或工具列觸發 Undo/Redo 後複習畫面不會即時回復上一題狀態，也缺少桌面版標準的 **`Z` 鍵複習復原**。
  - `assets/anki-preferences.js` 下列開關目前在執行期無對應效果或無 CSS：
    - `showRemainingCount`：`assets/anki-native-theme.css`（全檔 808 行，包含第 454–482 行偏好設定 CSS 區塊）缺少 `.anki-pref-hide-remaining` 規則。
    - `spaceEnterAnswers`：未接入 `Ti` 鍵盤處理。
    - `interruptAudio`：翻面／換題時未停止仍在播放的音訊。
    - `timeboxTimeLimit`：複習期間未計時並在達時限時發出休息提醒。
    - `language`（`zh-TW` / `en`）：切換後主介面無對應語言切換效果。
- **要做成**：
  1. 讓 `Ti` 訂閱 `anki:db-changed`（適當同步當前卡／剩餘佇列），並在複習中支援 `Z` 鍵復原上一筆評分與卡況變更。
  2. 補齊 `showRemainingCount` CSS/DOM、`spaceEnterAnswers`、`interruptAudio` 與 `timeboxTimeLimit` 的實際執行邏輯；不打算立即完成全文翻譯的 `language` 開關應清楚標註「目前僅支援繁體中文」並停用切換，勿保留無效假開關。

### 6. 統計頁面單一入口化與補齊 `@media print` 列印 PDF 樣式
- **現況問題**：
  - 主介面頂部按鈕／牌組選單的「統計」仍開啟 `assets/index-CDBUcjrH.js` 內的舊元件 `Fi`（日曆切日使用 `.setHours(0,0,0,0)` + `.toISOString().slice(0,10)` 在 UTC+ 正時區〔如台灣 UTC+8〕會退回前一天，且無 PNG/PDF 匯出與 FSRS D/S 圖），而新的 `openAdvancedStatsModal`（`assets/anki-complete-suite.js` 第 2411 行）則另外放在工具選單。
  - `#as-print-pdf` 僅呼叫 `window.print()`，但 `assets/anki-native-theme.css` 全檔沒有 `@media print` 規則，列印或輸出 PDF 時會受限於 `position: fixed` 與內部捲動高度而遭到裁切。
- **要做成**：
  - 將進階統計（PNG 匯出、列印 PDF、FSRS Stability/Difficulty 分布、依使用者設定 `dayCutoffHour` 與本地時區切日）直接整合進主統計入口，並補寫乾淨的 `@media print` 樣式確保完整輸出統計內容而不印出背景按鈕與遮罩。

### 7. Google Drive 衝突解決閉環與雙端實機 OAuth 驗證
- **現況問題**：
  - `assets/anki-gdrive-sync.js` 第 1132 行的 `applyConflictResolution` 更新本機 IndexedDB 後，**沒有更新 `saveBaseNoteFlds`（三方合併基準）**，也沒有標記待推送或觸發完成推送，導致下一輪同步仍可能將同一筆資料判定為衝突。
  - 目前尚無實機雙端設定檔互同步、>4.5MB 媒體續傳與 iPad「加入主畫面」Standalone Redirect OAuth 的實體執行紀錄。
- **要做成**：
  1. 在 `applyConflictResolution` 成功寫回本機後同步更新該筆記之合併基準快照，並引導或自動完成推回雲端，補上兩輪連續同步的單元測試。
  2. 提供實機 OAuth ＋ 雙端衝突 ＋ 大檔續傳的明確測試步驟；若執行當下無使用者提供之 Google OAuth Client ID 與實體 iPad，需在回覆誠實區分「已通過的自動化項目」與「受限於帳號／硬體尚未實測的項目」。

---

## P2 — 離線完整性、延伸排程與真實瀏覽器 E2E 驗收

1. **補齊 `sw.js` 離線快取所有 KaTeX 字型**：
   - `assets/vendor/katex/fonts/` 目錄下實際有 **20 個 `.woff2` 字型檔**，但 `sw.js` 的 `PRECACHE_ASSETS`（第 21–27 行）只列了 7 個，且 `CACHE_NAME` 為 `'anki-ipad-v20'`。須將這 20 個 `.woff2` 字型與最新資源清單納入快取，並遞增 `CACHE_NAME`。
2. **修正 `server.js` 點號目錄阻擋並建立 Playwright／Chromium E2E 測試**：
   - `server.js` 呼叫 `res.sendFile(indexHtmlPath)` 時若路徑上層含 `.` 開頭資料夾會被拒回 `404`（造成 `node --test server.test.js` 失敗）；請修正該邊界處理（維持對敏感檔案的阻擋）。
   - 新增可自動執行的真實瀏覽器（如 Playwright）測試腳本，起站後實際跑通：**新增卡片（貼圖＋Sticky）→ 瀏覽器編輯保存保留 HTML → 搜尋與建立篩選牌組 → 複習（`{{type:}}` ＋兄弟卡擱置＋`Z` Undo）→ `.apkg`/`.colpkg` 匯出清空重匯入檢查**，驗證主控台無錯誤。
3. **Custom Scheduling 受限 JS 沙盒（可選）**：
   - 若要對齊桌面版牌組選項的 FSRS Custom Scheduling，僅實作受限 JavaScript 沙盒（只暴露單卡記憶體狀態與基本排程結果調整，加設錯誤隔離），並在 UI 註明不等同 `.ankiaddon`；若評估暫不開放則維持「桌面版專屬／未啟用」標示。

---

## 完成定義（驗收基準）

1. `node --test tests/enhancements.test.js` 與 `node --test server.test.js` 皆通過（0 failed），且針對上述 P0/P1 新增了明確斷言測試（含 `DOMPurify` + `compareTypeAnswer`、`.apkg`/`.colpkg` round-trip、FSRS-6 官方向量、CMRR/模擬器敏感度、`queue: -2/-3` 解推遲、`applyConflictResolution` 基準更新）。
2. 提供並通過真實瀏覽器（Chromium / Playwright）E2E 操作驗證與 Console 無報錯紀錄，不以純 Node 函式單測替代真實畫面與 IndexedDB 運作。
3. 未重寫已完成之核心模組、未加入 AnkiWeb 同步或 Python add-on 執行；所有偏好設定開關、版號文字與限制說明皆與實際生效行為一致。
