// 替榜單上還沒有中文摘要的專案寫摘要：npm run summarize
// 只想試寫看看、不存檔：npm run try-summaries，後面可以加專案名稱，例如 npm run try-summaries n8n-io/n8n
//
// 環境變數（在本機可以寫在 .env 檔案裡）
//   GEMINI_API_KEY  必填。在 https://aistudio.google.com/apikey 建立
//   GEMINI_MODEL    想換模型時才需要，預設 gemini-3.5-flash-lite
//   GITHUB_TOKEN    選填。README 的檔名比較特別時，才會用到 GitHub API

import { appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGemini } from './lib/gemini.mjs';
import { loadJson } from './lib/store.mjs';
import { fillSummaries, writeSummaries } from './lib/summaries.mjs';

const LIMIT = 400; // 一次最多寫幾個。目前看到的免費額度是每天 500 次請求，留一些給不合格要重寫的
const MINUTES = 30; // 最多寫多久。只有第一次會寫這麼久，沒寫完的下次會接著寫

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = join(ROOT, 'site', 'data', 'boards.json');
const key = process.env.GEMINI_API_KEY;
const deadline = Date.now() + MINUTES * 60_000;
const ai = key && createGemini({ key, model: process.env.GEMINI_MODEL || undefined, deadline });

if (process.argv.includes('--try')) await tryOut(process.argv.slice(2).filter((x) => x !== '--try'));
else if (ai) await fill();
else tell('notice', '還沒設定 GEMINI_API_KEY，這次不寫中文摘要，新上榜的專案先顯示原本的說明。步驟在 README。');

// 在 GitHub Actions 裡，會變成執行頁面上的提醒
function tell(level, text) {
  console.log(process.env.GITHUB_ACTIONS ? `::${level}::${text}` : text);
}

async function fill() {
  const { count, left, stopped } = await fillSummaries({ stateDir: join(ROOT, 'state'), outFile: PAGE, ai, limit: LIMIT, deadline });
  if (stopped) tell('warning', `中文摘要提早結束：${stopped}。沒寫到的先顯示原本的說明，下次再寫。`);
  const report = `中文摘要 新寫 ${count} 則，還缺 ${left} 則（${ai.model}，請求 ${ai.used()} 次）`;
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `- ${report}\n`);
}

// 和現有的摘要並排，方便比較寫得好不好
async function tryOut(names) {
  if (!ai) {
    console.error('找不到 GEMINI_API_KEY。在專案資料夾新增 .env 檔案，裡面寫一行 GEMINI_API_KEY=你的金鑰');
    process.exitCode = 1;
    return;
  }
  const boards = await loadJson(PAGE);
  if (!names.length) names = boards.gain['1d'].slice(0, 5);
  const known = names.filter((name) => boards.repos[name]);
  const { written, stopped } = await writeSummaries({ names: known, repos: boards.repos, ai, deadline });
  for (const name of names) {
    const repo = boards.repos[name];
    console.log(`\n${name}`);
    if (!repo) console.log('  不在目前的榜單上，略過');
    else console.log(`  現在：${repo.zh || repo.desc || '（沒有說明）'}\n  試寫：${written[name] ?? '（沒寫成）'}`);
  }
  if (stopped) console.log(`\n提早結束：${stopped}`);
}
