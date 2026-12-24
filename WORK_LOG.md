# 工作紀錄（WORK LOG）

> 新紀錄加在最上方。

## 2026-12-25 — TASK-001：將 LinWeb-Fast 目前進度遷入 TheLiberalArtsPressAd/lin

- **變更檔案**：
  - 刪除（舊 `main` 內容）：5057 個舊站檔案（`assets/`、`drops.html`、`equip.html`、`index.html`、`items.html`、`maps-index.html`、`mobs.html`、`npcs.html`、`skills.html`、`serve.py` 等）
  - 新增：`LinWeb-Fast/` 目前進度全部原始碼與文件（`serve.mjs`、`package.json`、`overlay/`、`tests/link.test.mjs`、四份進度文件）
  - 新增：`README.md`、`.gitignore`、`PLAN-C-FAST-CLIENT-SPEC.md`
  - 排除（不納入版控）：`protocol-main-dump.txt`、`main-defs-dump.txt`、`main-events-dump.txt`、`dispatch-dump.txt`、`selected-events.txt`（暫存分析檔，仍在本機）
- **修改摘要**：清除 `TheLiberalArtsPressAd/lin` 舊有網站資料，改放 `D:\web 天堂\WEB\LinWeb-Fast` 目前進度；舊資料保留於 Git 歷史（未 force push）。`LinWeb-Fast` 目錄初始化為 Git repo 並接上 `origin/main`。舊站 5057 檔已自 `main` 移除（父 commit `6559d73` 仍保留歷史，repo 大小暫未縮減；若要完全清除歷史需另行 force push／重建 repo）。
- **測試與錯誤檢查**：
  - `node --check`（`serve.mjs`、`overlay/js/link.js`、`overlay/js/pack.js`、`overlay/js/local-server/*.js`、`tests/link.test.mjs`，共 10 檔）→ 全部 OK
  - `node tests/link.test.mjs` → 12 pass／0 fail（exit 0）
  - `npm test` → 失敗：`Cannot find module 'tests/smoke.mjs'`（exit 1）；已記錄為 BUG-001，屬 TASK-002 範圍
- **Commit**：`9e13c6b` `feat(TASK-001): replace legacy site with LinWeb-Fast current progress`
- **Push**：`origin/main` `6559d73..9e13c6b`（push 成功；GitHub API 驗證 `refs/heads/main` = `9e13c6be1544b367ed30946778ff7dd44c5f1a62`）

## 2026-12-25 — Plan C Milestone 1→3 實作（進行中，後續由 TASK-001 接續）

- **變更檔案**：待完成後彙整
- **修改內容**：待完成後彙整
- **測試與錯誤檢查**：待完成後填入實際指令與結果
- **Commit**：無（當時目錄非 Git repo）
- **Push**：未執行（無 remote；已由 TASK-001 接上）
