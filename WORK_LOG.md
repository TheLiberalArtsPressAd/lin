# 工作紀錄（WORK LOG）

> 新紀錄加在最上方。

## 2026-12-25 — TASK-005（續）：記錄 commit hash 與遠端驗證

- **變更檔案**：`PROGRESS.md`、`NEXT_TASK.md`、`WORK_LOG.md`
- **修改摘要**：記錄本輪 TASK-002～005 的 commit hash（`59f40f7`、`7caf3c6`、`e3dbd7f`）與 push／遠端驗證結果；Plan C Milestone 1→3 全數完成。
- **測試與錯誤檢查**：
  - push 前已 `git fetch origin`（無遠端新 commit），`main...origin/main` 領先 3 個 commit。
  - `git push origin main` → `2cbaf9f..e3dbd7f  main -> main`（exit 0）。
  - `git ls-remote origin refs/heads/main` → `e3dbd7fb5f03a14b55c03aaf489d1bc0ac842bf4`，與本機 `git rev-parse HEAD` 一致。
  - 本紀錄 commit 建立後再次 push，並以 `git ls-remote origin refs/heads/main` 驗證最終 main tip。
- **Commit**：
  - `59f40f7` `feat(TASK-002,TASK-003): add smoke tests and implement local engine, data-loader indexes and protocol bridge`
  - `7caf3c6` `fix(TASK-004): silence optional-asset 404s and add compression and 304 caching in serve.mjs`
  - `e3dbd7f` `docs(TASK-005): update progress docs with Milestone 1-3 verification and E2E results`
  - 本紀錄 commit：`docs(TASK-005): record task commit hashes and remote verification`（push 後由 `git ls-remote` 驗證）
- **Push**：`origin/main` `2cbaf9f..e3dbd7f` 成功（遠端 `e3dbd7fb5f03a14b55c03aaf489d1bc0ac842bf4`）；本紀錄 commit 接續 push 成功並驗證。

## 2026-12-25 — TASK-002～TASK-005：Plan C Milestone 1→3 完成、瀏覽器 E2E 與文件更新

- **變更檔案**：
  - 新增：`overlay/js/local-server/engine.js`、`overlay/js/protocol.js`、`tests/smoke.mjs`
  - 修改：`overlay/js/local-server/data-loader.js`、`serve.mjs`
  - 修改（文件）：`PROGRESS.md`、`NEXT_TASK.md`、`WORK_LOG.md`、`BUG_TRACKER.md`、`README.md`
  - 清理（本機、原本已被 `.gitignore` 排除）：`dispatch-dump.txt`、`main-defs-dump.txt`、`main-events-dump.txt`、`protocol-main-dump.txt`、`selected-events.txt`
- **修改摘要**：
  - `engine.js`：`createEngine()` 單機引擎，實作 Milestone 1（登入／創角／選角／進圖／移動／轉向／傳送／進傳點／聊天／存檔重載）、Milestone 2（怪物生成與 AI、普攻／技能、命中／暴擊／傷害／掉落／金幣／經驗／升級、撿物／丟物／刪物／喝水／穿脫裝備／強化卷軸）、Milestone 3（AUTO 自動掛機、NPC 對話／商店買賣／傳送、書籤、GM 指令 `.level`／`.gold`／`.item`／`.tp`、`gmItem`）。
  - `data-loader.js`：optional tables 容錯（單表失敗不中斷）、`optimizeIndexes`、`indexes`。
  - `protocol.js`：`L1Connection` 同名相容層，方法轉接 `createEngine()`，`engine.emit` 轉發至連線事件，wildcard `'*'`、非同步 `init`。
  - `serve.mjs`：缺失的 `/data/maps/m*/mm*_*.png` 回 204（保留 `world.js` flags-grid fallback）；無 `?r=` 的缺失 `/gfx/<id>.json` 回 `{"subs":[]}`；新增 Brotli／gzip 壓縮與 `ETag`／`If-None-Match`／`If-Modified-Since` 304。
- **測試與錯誤檢查**：
  - `node --check`（`serve.mjs`、`tests/smoke.mjs`、`tests/link.test.mjs`、`overlay/js/link.js`、`pack.js`、`protocol.js` 及 `local-server/` 7 個模組，共 12 檔）→ 全部 OK
  - `npm test` → tests 11／pass 11／fail 0（約 0.24 秒，exit 0）
  - `node tests/link.test.mjs` → pass 12／fail 0（約 33.5 毫秒）
  - 初次 smoke 為 3 pass／3 fail，修正 `pickUp` 整疊撿取、`deleteItem` 數量、`npcResult` 賣出簽名後全綠（BUG-003）。
  - 瀏覽器 E2E（Edge headless＋raw CDP，最終輪 exit 0）：consoleErrors 0、consoleWarnings 0、exceptions 0、logErrors 0、badResponses 0、failedRequests 0、關鍵請求 200 × 357；FPS 60.2（待機）／60.2（AUTO）；首次進圖傳輸 2,729,827 bytes（解壓 7,279,375）；重載傳輸 69,195 bytes；JS Heap 25.9 MB（used）／58.6 MB（total）；AUTO 切換（`lmui-hit off`→`lmui-hit`→`lmui-hit off`）、HP 變動、EXP 100.0000%、重載後角色 `Lv.1 騎士` 保留並重進遊戲皆通過。首輪 E2E 曾出現 10 個 404（BUG-002），已修正。
- **Commit**：
  - `59f40f7` `feat(TASK-002,TASK-003): add smoke tests and implement local engine, data-loader indexes and protocol bridge`
  - `7caf3c6` `fix(TASK-004): silence optional-asset 404s and add compression and 304 caching in serve.mjs`
  - 文件 commit：待本文件更新後建立（見下一則紀錄）
- **Push**：待 push 後驗證（見下一則紀錄）

## 2026-12-25 — TASK-001：將 LinWeb-Fast 目前進度遷入 TheLiberalArtsPressAd/lin

- **變更檔案**：
  - 刪除（舊 `main` 內容）：5057 個舊站檔案（`assets/`、`drops.html`、`equip.html`、`index.html`、`items.html`、`maps-index.html`、`mobs.html`、`npcs.html`、`skills.html`、`serve.py` 等）
  - 新增：`LinWeb-Fast/` 目前進度全部原始碼與文件（`serve.mjs`、`package.json`、`overlay/`、`tests/link.test.mjs`、四份進度文件）
  - 新增：`README.md`、`.gitignore`、`PLAN-C-FAST-CLIENT-SPEC.md`
  - 排除（不納入版控）：`protocol-main-dump.txt`、`main-defs-dump.txt`、`main-events-dump.txt`、`dispatch-dump.txt`、`selected-events.txt`（暫存分析檔，已於 TASK-005 清理）
- **修改摘要**：清除 `TheLiberalArtsPressAd/lin` 舊有網站資料，改放 `D:\web 天堂\WEB\LinWeb-Fast` 目前進度；舊資料保留於 Git 歷史（未 force push）。`LinWeb-Fast` 目錄初始化為 Git repo 並接上 `origin/main`。舊站 5057 檔已自 `main` 移除（父 commit `6559d73` 仍保留歷史，repo 大小暫未縮減；若要完全清除歷史需另行 force push／重建 repo）。
- **測試與錯誤檢查**：
  - `node --check`（`serve.mjs`、`overlay/js/link.js`、`overlay/js/pack.js`、`overlay/js/local-server/*.js`、`tests/link.test.mjs`，共 10 檔）→ 全部 OK
  - `node tests/link.test.mjs` → 12 pass／0 fail（exit 0）
  - `npm test` → 失敗：`Cannot find module 'tests/smoke.mjs'`（exit 1）；已記錄為 BUG-001，屬 TASK-002 範圍（已於上方修正）
- **Commit**：`9e13c6b` `feat(TASK-001): replace legacy site with LinWeb-Fast current progress`
- **Push**：`origin/main` `6559d73..9e13c6b`（push 成功；GitHub API 驗證 `refs/heads/main` = `9e13c6be1544b367ed30946778ff7dd44c5f1a62`）
