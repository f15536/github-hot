# GitHub 熱榜

每天更新的 GitHub 排行：新增榜、爬升榜、總榜、創作者榜。範圍是所有 1,000 star 以上的公開專案，大約 6.8 萬個。

## 在自己的電腦上看

```powershell
npm start
```

打開 http://localhost:4173 。專案裡附的是範例資料，正式資料由 GitHub Actions 每天產生。

## 上線步驟

只需要做一次。GitHub、Cloudflare 和 Gemini 都用免費方案就夠。

1. **建立 GitHub repo。** 建議選 Public：公開 repo 的 Actions 沒有時數限制。Private 每月有 2,000 分鐘，第一個月補歷史資料時可能用完。建好後在這個資料夾執行：

   ```powershell
   git init -b main
   git add -A
   git commit -m "GitHub 熱榜"
   git remote add origin <你的 repo 網址>
   git push -u origin main
   ```

2. **註冊 Cloudflare。** 登入後打開 Workers & Pages 頁面，確認 Your subdomain 有名字，沒有就設一個。它是網址的後半段。
3. **取得兩個值。** Account ID 也在 Workers & Pages 頁面上。API token 到 Account API Tokens 頁面按 Create Token，在 Permission policies 的 Custom 選單選 Edit Cloudflare Workers。
4. **取得 Gemini 金鑰。** 新上榜的專案要靠它寫中文摘要。用 Google 帳號登入 [AI Studio](https://aistudio.google.com/apikey)，按 Create API key。先看過下面「中文摘要」的使用條款再決定要不要用免費方案。沒有金鑰網站照樣會更新，只是新上榜的專案會顯示原本的說明，通常是英文。
5. **放進 GitHub。** 在 repo 的 Settings → Secrets and variables → Actions 新增三個 secret：`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`GEMINI_API_KEY`。不要把它們寫進會上傳的檔案，也不要貼到聊天室。
6. **手動跑第一次。** 到 Actions → 每日更新 → Run workflow。第一次大約 2 小時，完成後網站就會換成正式資料。

網址是 `https://github-hot.<你的子網域>.workers.dev`。想換名字就改 `wrangler.jsonc` 裡的 `name`。

## 每天會發生什麼事

台灣時間 06:47 開始，正常情況 8 點前完成。GitHub 忙的時候排程會延遲。

1. 用搜尋 API 抓下所有 1,000 star 以上的專案，依 star 數分成很多小段，約 25 分鐘。
2. 和 24 小時、7 天、30 天前的快照比較，算出增加量。每次執行的時間不會剛好差 24 小時，所以用前後兩份快照推算準確時刻的數字。
3. 還沒有舊快照的專案，用 GitHub 的 star history API 補過去 30 天。每天最多補 1,500 個，成長快的優先。
4. 快照存到 `data` 分支。
5. 替新上榜的專案寫中文摘要，估計平常每天 30 到 60 個，第一天約 300 個。
6. 榜單部署到 Cloudflare。

中途失敗時不會動到舊資料，網站會維持前一天的榜單，右上角的更新時間也會停在那天。

### 剛上線的一個月

| 榜單 | 什麼時候涵蓋全部專案 |
|---|---|
| 總榜、創作者榜 | 第 1 天 |
| 昨日 | 第 2 天 |
| 7 天 | 第 8 天 |
| 30 天 | 第 31 天 |

在那之前，榜單先從成長最快的一批專案計算，頁面上會註明。

## 中文摘要

Gemini 讀每個專案的說明和 README 開頭，寫成一句 20 到 45 字的介紹。寫過的會存起來，不會重寫。程式會擋下簡體字、大陸用語、太長和夾帶網址的內容，請它重寫一次。還是不行就先顯示原本的說明，隔天再試。

**先試寫看看。** 在這個資料夾打開 `.env`（沒有就新增），寫一行 `GEMINI_API_KEY=你的金鑰` 後存檔：

```powershell
notepad .env
```

然後執行：

```powershell
npm run try-summaries
```

它會替目前昨日榜的前 5 名各寫一則，和現有的摘要並排，不會存檔。後面加上 `擁有者/名稱` 可以指定榜單上的專案。`.env` 不會被上傳。

**改掉寫得不好的。** 在 `data/summaries.json` 加一行 `"擁有者/名稱": "你的版本。"`，推上 GitHub。這裡的永遠優先，下次每日更新時換上。

**免費方案的條款**（[原文](https://aistudio.google.com/docs/terms)）：

- 提供給歐洲經濟區、瑞士、英國使用者的服務，只能用付費方案。這個網站任何人都看得到，但訪客不會直接用到 Gemini，只會看到事先寫好的文字，算不算在內條款沒有寫明。想要保險就在 AI Studio 開啟付費，程式不用改。照目前的價格估計每月 1 到 3 美元，通常要先儲值 5 美元。
- Google 可以用送出去的內容改進產品，也可能有人工檢視。這裡送出的都是公開的專案資料。

**沒有寫出來的時候**，到 Actions 打開那次執行，頁面上的提醒會寫原因：

- 額度用完：不用處理，隔天會接著寫。你的實際額度在 [AI Studio](https://aistudio.google.com/rate-limit) 看得到。
- 要求先驗證專案：到 [Projects](https://aistudio.google.com/projects) 按 Verify project，用手機掃 QR code。
- 模型停用：到 `scripts/lib/gemini.mjs` 換掉 `model` 的名稱。

## 要注意的事

- 公開 repo 連續 60 天沒有動靜時，GitHub 會停用排程。每天存回 `data` 分支算不算動靜，官方沒有寫明。如果榜單停止更新，先到 Actions 頁面看有沒有 Enable workflow 按鈕。
- `data` 分支是唯一的歷史紀錄，刪掉就要重新累積 30 天。

## 檔案

| 位置 | 內容 |
|---|---|
| `site/` | 網站本體，沒有建置步驟 |
| `scripts/daily.mjs` | 抓資料、算榜單 |
| `scripts/summarize.mjs` | 寫中文摘要 |
| `scripts/lib/` | 上面兩個程式共用的部分。換別家 AI 只要改 `gemini.mjs` |
| `scripts/state.sh` | 讀寫 `data` 分支 |
| `data/summaries.json` | 自己寫或改過的中文摘要，優先於每天自動寫的 |
| `test/` | 用模擬的 GitHub 和 Gemini 測試整個流程，執行 `npm test` |
