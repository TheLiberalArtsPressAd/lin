# 下一步工作（NEXT TASK）

> 最後更新：2026-12-25

## 目前任務

Plan C Milestone 1→3 與 TASK-001～TASK-005 已完成，無進行中任務。接續者可選：

1. [ ] 於實機手機／平板瀏覽器實測（`serve.mjs`＋觸控操作），記錄 FPS、記憶體與首次傳輸量。
2. [ ] 補強桌面瀏覽器 E2E：以更精確的 DOM 選擇器驗證 `i`（背包）／`c`（角色）快捷鍵面板與 NPC 對話／商店／傳送 UI。
3. [ ] （可選）小地圖地面塊 `mm*.png` 預生成或維持 fallback（目前 204＋`world.js` flags-grid fallback，與原站 404 行為一致）。
4. [ ] （可選）擴充測試覆蓋 NPC 商店買賣與技能分支（`tests/smoke.mjs` 為凍結驗收測試，變更需經使用者同意）。

## 阻塞事項

- 無。
- Push 狀態：已成功推送至 `origin/main`（`2cbaf9f..e3dbd7f`，最終紀錄 commit 接續推送；詳見 `WORK_LOG.md`）。

## 備註

- 開工前先確認 `git status`／`git log -1`；多 Agent 時只有主 Agent 可更新四份進度文件並 push。
- 本機執行 `serve.mjs` 需有同層 `../奇岩版天堂/website/` 素材鏡像（不納入版控）。
- E2E 腳本與截圖位於 `C:\Users\ma\Downloads\MultiInstanceFramework_VirtualIP\app\Data\instances\001\Temp\opencode\`（`lf-e2e.mjs`、`lf-e2e-result.json`、`lf-e2e-shots/`），不納入 repo。
- 開工前讀 `PROGRESS.md`、`WORK_LOG.md`、`BUG_TRACKER.md`，接續未完成項目。
