# 進度總覽（PROGRESS）

> 最後更新：2026-12-25
> 目前分支／commit：`main` @ `e3dbd7f`（TASK-002～005 程式與文件；TASK-005 最終紀錄 commit 見 `WORK_LOG.md`）
> Repo：`https://github.com/TheLiberalArtsPressAd/lin`

## 目前狀態

- 專案階段：LinWeb-Fast Plan C **Milestone 1→3 已完成**（純前端單機引擎＋Overlay 伺服器，零 WASM／PCK／XOR）
- Git：`main` 追蹤 `origin/main`；本輪 commits `59f40f7`（TASK-002／003）、`7caf3c6`（TASK-004）、`e3dbd7f`（TASK-005 文件），已推送至 `origin/main`（遠端 `refs/heads/main` = `e3dbd7fb5f03a14b55c03aaf489d1bc0ac842bf4`；最終紀錄 commit 見 `WORK_LOG.md`）
- 最近一次驗證（2026-12-25）：
  - `node --check` 全部 12 個 `.js`／`.mjs` 檔案 → 全部 OK
  - `npm test`（`node tests/smoke.mjs`）→ **11 tests／11 pass／0 fail**（約 0.24 秒，exit 0）
  - `node tests/link.test.mjs` → **12 pass／0 fail**
  - 瀏覽器 E2E（本機 `serve.mjs` ＋ Edge headless 1280×800、raw CDP 腳本）→ exit 0、0 錯誤，數據見下節

## 本次修改內容（TASK-002～TASK-005）

- **TASK-002**：建立 `tests/smoke.mjs`（凍結的 11 項驗收測試，補 BUG-001）。
- **TASK-003**：
  - `overlay/js/local-server/engine.js`（新增）：`createEngine()` 本機單機引擎，覆蓋 M1 登入／建角／選角／進圖／移動／傳送／存檔重載、M2 怪物生成與戰鬥／技能／掉落／撿物／穿裝／藥水／升級、M3 AUTO 掛機／NPC 對話與商店傳送／裝備強化／書籤／GM 指令（`.level`、`.gold`、`.item`、`.tp`）／`gmItem`。
  - `overlay/js/local-server/data-loader.js`：optional tables 容錯、`optimizeIndexes`、`indexes`。
  - `overlay/js/protocol.js`（新增）：`L1Connection` 同名相容層，方法轉接本機引擎，保留 `on`／`emit`、wildcard `'*'`、非同步 `init`，`engine.emit` 轉發至連線事件。
- **TASK-004**：
  - `serve.mjs`：對鏡像未收錄但客戶端可容忍的資源提供靜默回應——小地圖 `mm*.png` 缺失回 204（仍觸發 `img.onerror`，保留 `world.js` flags-grid fallback）；無 `?r=` 的 `/gfx/<id>.json` 缺失回 `{"subs":[]}`（等價 `look.js` 內建表 fallback）；新增 Brotli／gzip 壓縮與 `ETag`／`If-None-Match`／`If-Modified-Since` 304 重驗證。
  - 以瀏覽器 E2E 實測全流程並修正首輪的 404 雜訊（BUG-002）。
- **TASK-005**：清理本機暫存分析 dump（`*-dump.txt`、`selected-events.txt`，皆原本被 `.gitignore` 排除）；更新 `README.md`、`PROGRESS.md`、`NEXT_TASK.md`、`WORK_LOG.md`、`BUG_TRACKER.md`。

## 瀏覽器 E2E 實測（2026-12-25，最終輪）

- 環境：Windows、Microsoft Edge headless（`--headless=new --window-size=1280,800`）、Node 內建 WebSocket ＋ 原始 CDP（無 Playwright／npm 依賴）；`node serve.mjs --port <ephemeral> --host 127.0.0.1`
- 錯誤計數：consoleErrors **0**、consoleWarnings **0**、exceptions **0**、logErrors **0**、badResponses（≥400）**0**、failedRequests **0**；關鍵請求 200 × 357
- Overlay 載入：`protocol.js`、`engine.js`、`data-loader.js`、`storage.js`、`spawns.js`、`inventory.js`、`auto-hunt.js`、`combat.js` 全部 200
- 流程：登入 → 選角（3 空槽）→ 建角（配點 8→0、`createMs` 16 ms）→ 進圖（`enterToGameMs` 262 ms、canvas 1067×628）→ 畫面持續更新（全畫布 hash 兩次不同、移動後再變）→ AUTO（按鈕 class `lmui-hit off` → `lmui-hit` → `lmui-hit off`、HP 24/29、EXP 100.0000%）→ 重載（`reloadLoginMs` 1385 ms、角色 `Lv.1 騎士` 保留、`reloadLoginToSelectMs` 122 ms、重進遊戲）
- 效能：FPS **60.2**（待機 rAF 2 秒）／**60.2**（AUTO 中 3 秒）；JS Heap **25.9 MB**（used）／58.6 MB（total）、DOM nodes 1891
- 首次載入至進圖傳輸量：**2,729,827 bytes（約 2.60 MiB）**／解壓後 7,279,375 bytes（JS 901,011、JSON 336,753、圖片 1,132,913、其他 359,150；Brotli／gzip）
- 重載傳輸量：**69,195 bytes**（快取＋304）
- 截圖：`<TEMP>/opencode/lf-e2e-shots/01-login.png` … `13-reload-game.png`（本機暫存，不納入版控）

## 已完成

- [x] TASK-001：遷入 `TheLiberalArtsPressAd/lin`（`9e13c6b`，文件 `2cbaf9f`）
- [x] TASK-002：`tests/smoke.mjs` 建立（commit `59f40f7`，BUG-001 已修正）
- [x] TASK-003：`data-loader.js`、`engine.js`、`protocol.js` 完成，`npm test` 11/11 綠燈（commit `59f40f7`）
- [x] TASK-004：`serve.mjs` 可選資源靜默處理＋壓縮／304；瀏覽器 E2E 0 錯誤、FPS 60.2、首次傳輸 2.60 MiB（commit `7caf3c6`）
- [x] TASK-005：暫存分析檔清理、文件更新（commit 見 `WORK_LOG.md`）

## 未完成／後續建議

- [ ] 行動裝置實機（手機／平板）瀏覽器驗證（目前僅桌面 1280×800 headless Edge）
- [ ] E2E 的 `i`／`c` 快捷鍵面板偵測為 best-effort，未能明確判定背包／角色面板已開啟（僅列出常駐 HUD 圖層），可補強選擇器後重測
- [ ] （可選）小地圖地面塊 `mm*.png` 鏡像未收錄（原站也回 404），目前沿用 `world.js` 的 flags-grid fallback；如需完整地面小地圖可另行預生成

## 已知問題／偏離

- 素材鏡像未隨 repo 提供；其他機器執行 `serve.mjs` 需自備同層 `../奇岩版天堂/website/`（含 `../奇岩版天堂/.mirror-work/ingame/...` 碰撞資料 fallback）。
- 規格要求 Edge＋Playwright；因專案零 npm 依賴且環境無 Playwright，改用「本機 Edge headless ＋ Node 內建 WebSocket 直接送 CDP」腳本（置於暫存目錄，不納入版控），驗證流程與截圖等價。
- 原始鏡像未被修改；`serve.mjs` 僅在找不到檔案時於回應層處理。
- Push 結果：成功（`origin/main` `2cbaf9f..e3dbd7f`，`git ls-remote origin refs/heads/main` 驗證為 `e3dbd7fb5f03a14b55c03aaf489d1bc0ac842bf4`；最終紀錄 commit 接續推送並驗證，見 `WORK_LOG.md`）。
