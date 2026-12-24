# Bug 追蹤（BUG TRACKER）

| 編號 | 日期 | 現象 | 重現方式 | 狀態 | 修復 Commit |
| --- | --- | --- | --- | --- | --- |
| BUG-001 | 2026-12-25 | `npm test` 失敗：找不到 `tests/smoke.mjs` | 在 `LinWeb-Fast` 執行 `npm test` | 待修復（TASK-002） | - |

## 狀態說明

- 待修正 / 調查中 / 已修正 / 無法重現 / 已知問題（暫不處理）

## 詳細紀錄

### BUG-001 — `npm test` 找不到 `tests/smoke.mjs`

- 現象：`npm test` 以 exit 1 結束，訊息 `Cannot find module '...\tests\smoke.mjs'`。
- 重現步驟：在 `LinWeb-Fast` 目錄執行 `npm test`。
- 根因：`package.json` 的 `test` script 指向 `node tests/smoke.mjs`，但該檔尚未建立。
- 修復：待 TASK-002 建立 `tests/smoke.mjs` 後驗證；目前 `node tests/link.test.mjs` 自身 12 項測試全數通過。
- 驗證：尚未修復。
