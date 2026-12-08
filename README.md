# RO Survivors github page 網頁版

## This fork: private two-player co-op

**[Play this fork](https://oska626.github.io/ro-survivors-github-page/)**

Choose a character and click **Co-op**. Create a password-protected party, share
the invite code or link with one friend, and start together on Prontera.
The host must keep the game tab open. This is a prototype: two players, one map,
normal speed, local character saves, and no mid-run reconnection.
See [co-op and Railway setup](docs/railway-fork.md#two-player-co-op-prototype).
This fork publishes its own `main` branch; upstream Auto Sync is paused.

RO Survivors 是一款受《Ragnarok Online》啟發的生存動作遊戲。選擇職業、迎戰一波波怪物，並在升級時挑選技能。這個版本可直接在瀏覽器用訪客模式單機遊玩，免安裝、免註冊。
此版本主打每個人可自架網站，存檔可自由匯入匯出帶著走，不怕關服。

**[開始遊戲](https://ro.philforge.com/)**

**[加入 Discord 討論區](https://discord.com/invite/gnExqbfnj)**

## 存檔

- 角色和進度會儲存在瀏覽器的本機儲存空間（Local Storage）。重開機後，用同一個瀏覽器設定檔開啟相同網址即可繼續遊玩。
- 存檔會在清除網站資料時移除，換瀏覽器或裝置時也會使用各自的存檔。
- 要備份或轉移進度，請在角色選擇畫面按「匯出存檔」，預覽角色與裝備後再按「下載 JSON」。選擇「匯入存檔」後可先預覽，按「備份並匯入」會下載原有存檔，再以選取的檔案取代目前進度。

<img width="255" height="114" alt="截圖 2026-12-07 晚上8 01 35" src="https://github.com/user-attachments/assets/152c29d4-9e0c-4f1f-89d8-9cedfa9b5d68" />


## 遊玩方式

1. 開啟網頁後等素材載入，按「開始遊戲」，選擇職業並建立角色。
2. 進入普隆德拉的噴泉廣場，靠近遠征隊長並與他交談。
3. 選擇第一關「普隆德拉原野」，按「出發」並確認難度。
4. 戰鬥中攻擊和技能會自動施放。移動角色避開怪物，升級時選擇要新增或強化的技能。

電腦可用 `WASD`、方向鍵或點擊地面移動，靠近 NPC 後按空白鍵交談。手機可用觸控搖桿移動。

## 開放內容

- **擴充職業**：建立角色時可直接選擇跆拳、忍者、神槍手，遊戲內 Wiki 也能查看。
- **二轉技能與天賦**：沿用普隆德拉城堡的轉職流程，開放 14 個二轉職業的 84 個技能與 42 棵天賦樹。二轉職業等級從 1 開始，原有一轉天賦、裝備與進度保留。舊版已轉職角色在讀取時接上新流程；若有尚未完成的舊關卡，會等該場結束後再轉換。原一轉職業等級與經驗另存於角色資料中，不會重複重設二轉等級。
- **收藏商店**：與廣場的武器商人交談，再按「收藏商店」。可用卡普拉點數購買 63 件已有完整定義及素材的裝備和 5 張卡片。裝備以第 1 階、普通品質提供，只列出目前角色能使用的品項，不會自動裝備；售價依既有回收價計算，避免買賣套利。
- **無盡之塔**：二轉後與廣場的守塔人交談，依已擊敗的主線 MVP 逐區開放樓層，現有完整內容最高 60 層。計分模式、逐層模式、選技、永久強化及重設皆使用本機進度。逐層模式保留上次通關的樓層與配置；計分模式可儲存後於七天內續玩一次，從未完成樓層的起點恢復。塔進度會一起包含在匯出存檔中。
- **染色**：通過無盡之塔第 30 層解鎖 Bronze Sentry、第 50 層解鎖 Blood Savage、第 60 層解鎖 Black Guard；在龍之城燈籠祭擊敗蛇王一次，必定解鎖 Shadow，與寵物蛋掉落機率無關。解鎖後找造型師套用，既有角色的蛇王擊敗紀錄也會補解鎖。收藏商店不提供染色領取，已取得的染色保留；Ms008 挑戰不計入 Shadow 條件。
- **蛇王寵物**：在龍之城燈籠祭擊敗 Evil Snake Lord，有 1% 基礎機率掉落寵物蛋，套用現有掉落倍率。撿取後結算即可取得；不提供免費領取，已持有的不會重複掉落或重設親密度。Ms008 挑戰維持不掉戰利品。
- **珠寶商**：恢復製作與粉碎分頁，沿用原有配方、成本和品質機率；鑲嵌中的寶石不能拿去粉碎。取下已鑲嵌的寶石仍按原規則銷毀。
- **夢羅克金字塔**：擊敗哥布林王座的 Goblin King 且 GS 達 370 後開放（Lv 41–44，12 分鐘）。使用原版金字塔六樓 `moc_pryd06` 的地形、牆面、石柱、棺木、火炬與碰撞資料，從南側大廳出發；孤立的地形不會生成怪物。木乃伊、邪惡木乃伊、蛇女、黑狐、寶箱怪與 Osiris 使用原版八方向動畫及音效。普通怪以 Lv 41 計算經驗；3 分鐘出 Lv 42 Ghostring、6 分鐘出 Lv 43 Deviling、9 分鐘出 Lv 44 MVP Osiris，其他地圖的共用怪物等級保留。勾選「更強的首領」後，三隻頭目分別新增墓穴迴響、暗影之翼、墓穴環陣，以紫色預警提示。Osiris 出場後有 3 分鐘戰鬥時間，超時開始隕石。舊版金字塔戰鬥存檔會補足這 1 分鐘，重複續玩不會再次延長；新地圖會把原地圖界外的角色與頭目移回可行走地面，保留戰鬥時間與血量。

## 南門多人聊天室

在首頁按「開始遊戲」右側的「南門聊天室」後選擇人物，或在角色選擇畫面、噴泉廣場「好友」左側按「南門聊天室」，即可用目前角色進入同一個普隆德拉南門入口廣場。從噴泉廣場進入時，離開南門會返回噴泉廣場。

## Fork 後發佈自己的網頁版

用 GitHub 網頁介面就能完成。先 Fork 一份，再設定 GitHub Pages，並執行一次 Auto Sync。以下步驟都在**你自己的 fork** 操作。

### 1. 建立自己的 fork

1. 在右上角按 **Fork**。在 **Owner** 選自己的帳號，**Repository name** 可保留原名或改名。
2. 保留 **Copy the main branch only**，再按 **Create fork**。

![GitHub 儲存庫右上角的 Fork 按鈕](https://docs.github.com/assets/cb-34352/images/help/repository/fork-button.png)

### 2. 設定 GitHub Pages

1. 在你的 fork 上方按 **Settings**，再從左側選單點 **Pages**。
2. 在 **Build and deployment** 底下打開 **Source** 選單，選 **GitHub Actions**。

![GitHub 儲存庫上方的 Settings 分頁](https://github.com/user-attachments/assets/d8148cc3-a834-4b39-905b-039ae3b50829)

### 3. 執行第一次部署

在你的 fork 上方按 **Actions**。如果 GitHub 提示工作流程尚未啟用，先按畫面上的啟用按鈕。

![GitHub 儲存庫上方的 Actions 分頁](docs/images/github-actions-tab.png)

1. 左側選 **Auto Sync**。若有停用提示，先按 **Enable workflow**。
2. 按 **Run workflow**，在 **Branch** 保留 `main`，再按選單中的 **Run workflow**。
3. 完成後會接著啟動 **Deploy RO Survivors to GitHub Pages**。到 Actions 點開這個流程，等 **deploy** 出現綠色勾勾。

![在 Actions 左側選擇 Auto Sync](docs/images/github-enable-workflow.png)

### 4. 開啟自己的遊戲網址

部署成功後，回到 **Settings → Pages**，按 **Visit site** 就能開始玩。

如果保留原本的儲存庫名稱，網址會是 `https://你的帳號.github.io/ro-survivors-github-page/`；改名後，網址最後一段會使用新的儲存庫名稱。

![GitHub Pages 發布成功後的網站網址和 Visit site 按鈕](https://github.com/user-attachments/assets/61e44a0a-001b-435a-8226-959319f3d812)

### 之後如何更新？

Auto Sync 啟用後，每六小時會自動檢查並發布新的正式版本。想立即更新時，到 **Actions → Auto Sync → Run workflow**，保留 `main` 執行即可。

<details>
<summary>已經有舊 fork？先更新一次同步工具</summary>

在自己的 fork 回到 **Code**，按 **Sync fork → Update branch**，再照上面的第 3 步執行 Auto Sync。

![GitHub fork 首頁檔案列表上方的 Sync fork 選單](docs/images/github-sync-fork.png)

如果有自己的修改而發生衝突，請先處理衝突；不要用 **Discard commits** 捨棄修改。詳細處理方式見[發布與同步說明](docs/ci-publication.md)。

</details>

### 問題排除

- **找不到 Run workflow**：確認 Actions 已啟用，並在左側選擇 **Auto Sync**。
- **部署失敗**：點開失敗紀錄查看原因；修正後，再執行一次 **Auto Sync → Run workflow**。若訊息指出 `published` 分支不允許部署，依[分支設定說明](docs/ci-publication.md#部署分支不允許發布)處理。
- **網站暫時顯示 404**：確認 deploy 已成功，等幾分鐘後再從 **Settings → Pages → Visit site** 開啟。

其他情況見[發布與同步說明](docs/ci-publication.md)。
