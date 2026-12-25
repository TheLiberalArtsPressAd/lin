# LinWeb-Fast — 天堂 Web 版（Plan C）

純前端單機版網頁天堂的 Overlay 專案：不載入 Godot Mono WASM／PCK，透過 `serve.mjs` 以 overlay 覆寫原始鏡像的網路與解碼層，直接使用既有 Canvas 2D 引擎與素材。

## 目前狀態

- 階段：Plan C **Milestone 1→3 已完成並通過驗證**（本機單機引擎＋Overlay 伺服器；零 WASM／PCK／XOR）。
- 驗證摘要：`npm test` 11/11、`tests/link.test.mjs` 12/12、桌面瀏覽器 E2E 全流程 0 錯誤／FPS 60.2／首次進圖傳輸約 2.60 MiB（詳見 [PROGRESS.md](PROGRESS.md)）。
- 進度：[PROGRESS.md](PROGRESS.md)
- 下一步：[NEXT_TASK.md](NEXT_TASK.md)
- 修改紀錄：[WORK_LOG.md](WORK_LOG.md)
- Bug 追蹤：[BUG_TRACKER.md](BUG_TRACKER.md)
- 規格文件：[PLAN-C-FAST-CLIENT-SPEC.md](PLAN-C-FAST-CLIENT-SPEC.md)

## 目錄結構

- `serve.mjs`：零依賴 Overlay 靜態伺服器；先讀 `overlay/`，找不到時回退讀取 `../奇岩版天堂/website/`，提供 `/api/*` 本機 stub、可選資源靜默 fallback、Brotli／gzip 壓縮與 ETag／304。
- `overlay/js/`：覆寫模組（`link.js`、`pack.js`、`protocol.js`）與 `local-server/` 單機引擎模組（`engine.js`、`data-loader.js`、`combat.js`、`spawns.js`、`inventory.js`、`auto-hunt.js`、`storage.js`）。
- `tests/`：`smoke.mjs`（11 項驗收測試，`npm test`）、`link.test.mjs`（12 項 link 模組測試）。

## 本機執行

前置條件：

- Node.js >= 20
- 與 `LinWeb-Fast` 同層需有 `奇岩版天堂/website/` 素材鏡像（不在本 repo 內，約數 GB；原始 `奇岩版天堂.rar` 亦不納入版控）。

```powershell
node serve.mjs          # http://localhost:8080/
npm test                # 11 pass
node tests/link.test.mjs
```

## 備註

- 舊版 `lin` repo 內容已由本專案取代（舊資料仍保留於 Git 歷史）。
- 原始素材鏡像不會被修改；本機暫存分析 dump（`*-dump.txt`、`selected-events.txt`）已清理，仍列於 `.gitignore`。
