# Bug 追蹤（BUG TRACKER）

| 編號 | 日期 | 現象 | 重現方式 | 狀態 | 修復 Commit |
| --- | --- | --- | --- | --- | --- |
| BUG-001 | 2026-12-25 | `npm test` 失敗：找不到 `tests/smoke.mjs` | 在 `LinWeb-Fast` 執行 `npm test` | 已修正（TASK-002） | `59f40f7` |
| BUG-002 | 2026-12-25 | 瀏覽器 E2E 首輪出現 10 個 404（`/gfx/1257,959,447,454.json`、`/data/maps/m0/mm1_0.png`、`mm1_1.png`，重載前後各一輪） | 執行 `lf-e2e.mjs` 全流程 | 已修正（TASK-004） | `7caf3c6` |
| BUG-003 | 2026-12-25 | engine 初次 smoke 3 pass／3 fail：整疊撿取未移除地面物件、`deleteItem` 以 `Infinity` 當數量被轉成 0、`npcResult` 賣出呼叫簽名錯誤 | 修正前 `engine.js` 執行 `npm test` | 已修正（TASK-003） | `59f40f7` |

## 狀態說明

- 待修正 / 調查中 / 已修正 / 無法重現 / 已知問題（暫不處理）

## 詳細紀錄

### BUG-001 — `npm test` 找不到 `tests/smoke.mjs`

- 現象：`npm test` 以 exit 1 結束，訊息 `Cannot find module '...\tests\smoke.mjs'`。
- 重現步驟：在 `LinWeb-Fast` 目錄執行 `npm test`。
- 根因：`package.json` 的 `test` script 指向 `node tests/smoke.mjs`，但該檔尚未建立。
- 修復：建立 `tests/smoke.mjs`（11 項驗收測試）並完成 TASK-003 引擎與 protocol 實作。
- 驗證：`npm test` → 11 tests／11 pass／0 fail（exit 0）。

### BUG-002 — 瀏覽器 E2E 首輪 10 個 404 網路錯誤

- 現象：E2E 首輪 `badResponses: 10`、`logErrors: 10`、`criticalStatuses: { "200": 361, "404": 6 }`（重載前後重複）；404 路徑為 `/gfx/1257.json`、`/gfx/959.json`、`/gfx/447.json`、`/gfx/454.json`、`/data/maps/m0/mm1_0.png`、`/data/maps/m0/mm1_1.png`。
- 重現步驟：啟動 `serve.mjs`，用瀏覽器登入並進入說話之島（m0），觀察 console／network。
- 根因：這些是客戶端可容忍的選用資源——`/gfx/<id>.json` 為 `look.js` 的特效方向表（缺檔時已有內建表 fallback `t[n] || []`）；`mm*.png` 為小地圖地面塊，鏡像全部地圖目錄均無此檔，`.mirror-work/fam-view.txt` 與 `.mirror-work/doc-rl2.txt` 亦顯示原站 `https://webl1.com/data/maps/m0/mm1_0.png` 本身就回 404，`world.js` 以 `img.onerror` → flags-grid fallback 處理。
- 修復（`serve.mjs`）：找不到檔案時，`/data/maps/m*/mm*_*.png` 回 `204`（仍觸發 `img.onerror`，保留 flags-grid fallback，且 Chrome 不記 404）；無 `?r=` 的 `/gfx/<id>.json` 回 `200 {"subs":[]}`（`subs` 為空即走 `look.js` 內建表 fallback）。未修改原始鏡像。
- 驗證：E2E 最終輪 `badResponses: 0`、`logErrors: 0`、`consoleErrors: 0`、`criticalStatuses: { "200": 357 }`；小地圖 fallback 與特效正常運作；`npm test` 11/11 通過。

### BUG-003 — engine 初次 smoke 測試 3 項失敗

- 現象：初次執行 smoke 為 3 pass／3 fail，失敗訊息對應：
  1. `pickUp` 整疊撿取：地面物件已滿疊進背包後未自 `objects` 移除（測試仍讀取 `firstObj.count`）。
  2. `deleteItem`：以 `Infinity` 當刪除數量，inventory 的 `int(Infinity, 0)` 得 0，物品未被移除。
  3. `npcResult` 賣出（status code 1）：呼叫 `sellItems` 時多傳了 `npcKey`，簽名應為 `sellItems(ctx, actor, pairs)`。
- 重現步驟：修正前於 `LinWeb-Fast` 執行 `npm test`。
- 根因：引擎對既有 `inventory.js` helper 的簽名與邊界條件誤用。
- 修復（`overlay/js/local-server/engine.js`）：整疊撿取時自 `objects` 刪除地面物件並 emit `remove`（不歸零 `obj.count`）；部分撿取才遞減 `obj.count`。`deleteItem` 改用 `1_000_000_000`。`npcResult` 改呼叫 `sellItems(engine, p, pairs)`。
- 驗證：`npm test` → 11 tests／11 pass／0 fail（exit 0）。

## 已知限制（非 Bug）

- E2E 的 `i`／`c` 快捷鍵面板偵測為 best-effort，回傳僅常駐 `lmui-*` HUD 圖層，未能證明背包／角色面板已開啟；已列於 `NEXT_TASK.md` 待補強。
- 行動裝置實機與觸控操作尚未實測；目前僅桌面 1280×800 headless Edge 驗證。
