# 進度總覽（PROGRESS）

> 最後更新：2026-12-25
> 目前分支／commit：`main` @ `9e13c6b`（TASK-001 內容遷移）
> Repo：`https://github.com/TheLiberalArtsPressAd/lin`

## 目前狀態

- 專案階段：LinWeb-Fast Plan C（Milestone 1→3 實作中）
- Git：已接入 `TheLiberalArtsPressAd/lin`（`main`，upstream `origin/main`）
- 最近一次驗證（TASK-001 遷移）：
  - `node --check` 全部 10 個 `.js`／`.mjs` 檔案 → 全部 OK
  - `node tests/link.test.mjs` → 12 pass／0 fail（exit 0）
  - `npm test` → 失敗：找不到 `tests/smoke.mjs`（BUG-001，對應 TASK-002）
  - 遠端驗證：GitHub API `refs/heads/main` = `9e13c6be1544b367ed30946778ff7dd44c5f1a62`；root 僅含新進度檔案，共 19 個追蹤檔案

## 本次修改內容（TASK-001）

- 以 `LinWeb-Fast` 目前進度取代 `TheLiberalArtsPressAd/lin` 舊有內容（舊站 5057 個檔案自 `main` 移除，歷史保留）。
- 補上 `README.md`、`.gitignore`、`PLAN-C-FAST-CLIENT-SPEC.md`。
- 暫存分析 dump（`*-dump.txt`、`selected-events.txt`）留在本機、不納入版控。
- 素材鏡像 `../奇岩版天堂/website/` 與 35 GB rar 不納入版控（維持 overlay 回退架構）。

## 已完成

- [x] TASK-001：將 LinWeb-Fast 目前進度加入 `TheLiberalArtsPressAd/lin`（commit `9e13c6b`，push 後遠端已驗證）
- [x] Overlay 伺服器 `serve.mjs`、`overlay/js/link.js`、`pack.js` 及既有 local-server 模組

## 未完成

- [ ] TASK-002：建立 `tests/smoke.mjs` 並確認 RED
- [ ] TASK-003：`overlay/js/local-server/data-loader.js` optional tables / indexes、`engine.js`、`overlay/js/protocol.js`
- [ ] TASK-004：啟動 `serve.mjs` 以 Edge + Playwright 全流程實測並記錄效能數據
- [ ] TASK-005：清理本輪暫存分析檔並更新進度文件

## 已知問題

- BUG-001：`npm test` 失敗（`package.json` 指向尚未建立的 `tests/smoke.mjs`），由 TASK-002 處理。
- 素材鏡像未隨 repo 提供；在其他機器執行 `serve.mjs` 需自備同層 `奇岩版天堂/website/`。
