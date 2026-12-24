# 下一步工作（NEXT TASK）

> 最後更新：2026-12-25

## 目前任務

1. [ ] TASK-002：建立 `tests/smoke.mjs` 並確認 RED（先補 BUG-001：`npm test` 找不到檔案）
2. [ ] TASK-003：完成 `overlay/js/local-server/data-loader.js`（optional tables / indexes）、`engine.js`、`overlay/js/protocol.js`，讓 `npm test` 全綠
3. [ ] TASK-004：啟動 `serve.mjs` 以 Edge + Playwright 實測全流程並記錄效能數據
4. [ ] TASK-005：清理本輪暫存分析檔（目前為本機未追蹤、已由 `.gitignore` 排除）並更新進度文件

## 阻塞事項

- 無（TASK-001 已接上 `origin/main`；push 憑證使用 `TheLiberalArtsPressAd`）。

## 備註

- 開工前先確認 `git status`／`git log -1`；多 Agent 時只有主 Agent 可更新四份進度文件並 push。
- 本機執行 `serve.mjs` 需有同層 `../奇岩版天堂/website/` 素材鏡像（不納入版控）。
- 開工前讀 `PROGRESS.md`、`WORK_LOG.md`、`BUG_TRACKER.md`，接續未完成項目。
