# 方案 C 實作規格：極致效能純前端單機版（`LinWeb-Fast`）

## 0. 核心目標與架構設計

- **目標**：徹底擺脫 Godot Mono WASM（56 MB `.wasm` ＋ 248 MB `.pck` ＋ 單執行緒卡頓），打造 **啟動 < 3 MB、60 FPS 零 Lag、手機也能穩跑、免 COOP/COEP** 的單機版網頁天堂。
- **零複製複用策略（Overlay 架構）**：
  - 在 `D:\web 天堂\WEB\LinWeb-Fast\` 建立獨立新專案，**不修改** `D:\web 天堂\WEB\奇岩版天堂\website\` 原始鏡像，也**不複製** 7 GB 素材。
  - `LinWeb-Fast/serve.mjs` 採兩層靜態查找：
    1. 優先讀取 `LinWeb-Fast/overlay/`（覆寫檔與單機模擬引擎）。
    2. 找不到則回退讀取 `D:\web 天堂\WEB\奇岩版天堂\website\`（直接複用全部 583,948 個已解密素材、Canvas 2D 渲染引擎 `world.js` / `look.js` / `crisp.js` / `hud.js` / `audio.js` 與 40+ 份 JSON 遊戲資料表）。
  - 對 `/gfx/`、`/data/maps/`、`/assets/`、`/item-icons/` 回傳 `Cache-Control: public, max-age=31536000, immutable`；對 `/api/*` 回傳乾淨的本機 JSON stub（消除 405 報錯）。

---

## 1. 目錄結構規劃

```text
D:\web 天堂\WEB\LinWeb-Fast\
├── serve.mjs                     # 零依賴 Overlay 伺服器（覆寫層 + 奇岩版天堂/website 回退 + immutable cache + /api stub）
├── package.json                  # scripts: serve, test
├── overlay/
│   └── js/
│       ├── pack.js               # 覆寫：明文 PNG 直載（移除 /api/packkey XOR 解密，零 CPU 負擔）
│       ├── link.js               # 覆寫：本機瞬連虛擬通道（不連 wss://，無斷線重連迴圈）
│       ├── protocol.js           # 覆寫：與原版相同 API 的 L1Connection，直接轉接本地單機引擎
│       └── local-server/
│           ├── engine.js         # 單機遊戲主迴圈（tick 100ms：怪物 AI、刷新、自動掛機、自然回血魔、Buff 倒數）
│           ├── data-loader.js    # 載入 /data/{items,drops,skills,mobs,bosses,portals,teleports,shopbuy,shopsell,npcmake,mapnames,sprwalk,spratk}.json
│           ├── combat.js         # 命中／傷害／暴擊／經驗值／升級／掉落計算（可參照 LinWeb-main 數值規則）
│           ├── spawns.js         # 各可達地圖（367 張）怪物與 NPC 出生點生成與巡邏（優先讀取現有 portals/teleports/mobs + 可選導入 l1j-spawns）
│           ├── inventory.js      # 背包、穿脫裝備、藥水消耗、強化卷軸、商店買賣、撿取地面物品
│           ├── auto-hunt.js      # 單機自動掛機（鎖定最近怪、尋路移動、普攻／技能施放、自動喝水、自動撿物）
│           └── storage.js        # localStorage / IndexedDB 存檔（帳號、角色列表、等級裝備背包、座標、記憶書籤、設定；支援匯出/匯入 JSON 備份）
└── tests/
    └── smoke.mjs                 # 啟動伺服器 + 單元／整合測試（登入、建角、進圖、移動、打怪、掉落、存檔重載）
```

---

## 2. 關鍵覆寫介面規格（與 `奇岩版天堂/website/js/main.js` 100% 相容）

> 實作前請先核對 `D:\web 天堂\WEB\奇岩版天堂\website\js\protocol.js` 的 `L1Connection` 原始方法簽名與 `this.emit(...)` 事件負載格式，確保 `main.js` **零修改即可無縫運作**。

### 2.1 `overlay/js/pack.js`（必做，效能與載入關鍵）
- 鏡像內的 173,642 張 `/gfx/*.png` 與 `/data/maps/m*/p*.png` **均已離線解密為明文 PNG**。
- 覆寫 `export function setSrc(img, url)` 直接設 `img.src = url`；`export function prefetch(url)` 直接用 `(new Image()).src = url`；`export const isPacked = () => false`。
- 效果：徹底移除 `/api/packkey` 請求、`fetch → arrayBuffer → XOR scramble → Blob → createObjectURL` 管線，圖片改由瀏覽器原生 HTTP Cache 與背景執行緒解碼。

### 2.2 `overlay/js/link.js`
- 保持與原版 `export class Link` 相同介面（`state`、`send()`、`close()`、`setWorld()`、`setAuto()`、`shown()`、`onData`、`onDown`、`onOpen` 等），呼叫即進入連線就緒狀態，不建立真實 WebSocket。

### 2.3 `overlay/js/protocol.js`（`LocalL1Connection`）
- 匯出同名 `export class L1Connection`，保留 `on(ev, fn)` / `emit(ev, data)`，依序實作以下分階段里程碑：

#### Milestone 1：可登入、建角、進地圖、自由行走、存檔（MVP）
- **方法**：`clientVersion`、`login`、`commonClick`、`createChar`、`deleteChar`、`enterWorld`、`mapLoaded`、`move`、`changeHeading`、`webTeleport`、`enterPortal`、`keepAlive`、`restart`、`chat`
- **事件**：`serverVersion`、`init`、`loginResult`、`news`、`charAmount`、`charPack`、`newChar`、`createStatus`、`deleteResult`、`loginGame`、`mapId`、`ownStatus`、`stats`、`invList`、`skills`、`object`、`remove`、`move`、`heading`、`teleport`、`chat`、`serverMsg`
- **驗收**：輸入任意帳密即可登入、建立 5 大職業男女角色、進入說話之島（map `0`）或任何可達地圖、滑鼠點擊／鍵盤流暢移動、傳送與進傳點切圖、重整頁面自動讀檔回到原座標。

#### Milestone 2：怪物刷新、戰鬥、技能、傷害數字、掉落、升級
- **方法**：`attack`、`useSkill`、`useItem`、`pickUp`、`dropItem`、`deleteItem`
- **事件**：`attack`、`action`、`hp`、`mp`、`hpMeter`、`effect`、`sound`、`aoeDmg`、`evade`、`invAdd`、`invUpdate`、`invDel`、`itemPick`、`visual`、`poly`、`haste`、`brave`、`effects`
- **驗收**：地圖上依區域生成怪物、點怪可攻擊並顯示飄浮傷害與音效、擊殺後噴裝／金幣掉地並獲得 EXP 升級、支援喝紅水／綠水／變身卷軸／基礎技能與魔法特效。

#### Milestone 3：自動掛機、NPC 商店／傳送／製作、裝備強化、GM 指令
- **方法**：`autoToggle`、`autoSettings`、`autoState`、`npcTalk`、`npcAction`、`npcAmount`、`npcResult`、`enhanceBatch`、`addBookmark`、`deleteBookmark`、`gmItem`
- **事件**：`autoStatus`、`autoTarget`、`autoSettings`、`autoLog`、`npcHtml`、`shopBuy`、`shopSell`、`bookmark`、`enhBroadcast`
- **驗收**：一鍵開啟內建 AUTO 自動找怪打怪喝水撿寶；可與城鎮 NPC 對話買賣道具與傳送；裝備強化與祝武／祝防正常運作；聊天框支援本機單機指令（如 `.level`、`.item`、`.tp`、`.gold` 方便測試）。

---

## 3. 效能拉滿檢查清單

1. **零 WASM / 零 PCK / 零 XOR**：首頁至進入遊戲傳輸量壓在 **< 3 MB**（首次進圖按需串流當前視野分區）。
2. **純事件驅動＋高效率快取**：所有靜態素材由 `serve.mjs` 掛上 `immutable` 快取，重複進入地圖 0 網路延遲。
3. **不破壞原引擎所有黑科技**：完整保留 `world.js` 的 512×512 離屏分塊快取（30 塊上限）、`wantStaged` 三階段載入、`dropRegions` 回收、`crowdTick` 擁擠降載、`look.js` 的 300 圖集 LRU、`crisp.js` 的文字快取與雙 Canvas 渲染。
4. **單機模擬與渲染解耦**：`engine.js` 以固定 100ms tick 運作，避免在 `requestAnimationFrame` 內做大量尋路或 AI 迴圈。

---

## 4. 驗證與驗收標準

1. 執行 `node serve.mjs` 開啟 `http://localhost:8080/`（或指定埠號）：
   - 0 個 404/405/500 錯誤、0 個 uncaught console error。
   - 登入 → 建角 → 進說話之島 → 移動 → 傳送 → 打怪 → 撿物 → 穿裝 → 開 AUTO 掛機 → 重新整理讀檔，全流程通過。
2. 執行自動化測試 `npm test` 全部通過。
3. 以瀏覽器實測記錄：啟動耗時、進入遊戲耗時、戰鬥/掛機平均 FPS、長掛後 JS Heap 記憶體佔用，確認全程穩定 60 FPS 無卡頓。
