// 每日更新：node scripts/daily.mjs
//
// 環境變數
//   GITHUB_TOKEN    必填。GitHub Actions 會自動提供；在本機要自己準備一組
//   HISTORY_BUDGET  這次最多替幾個專案回補歷史，預設 1500（額度不夠時會自動等下一個小時）

import { appendFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from './lib/github.mjs';
import { runDaily } from './lib/pipeline.mjs';
import { loadJson } from './lib/store.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE = join(ROOT, 'state');
const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.error('需要 GITHUB_TOKEN。沒有金鑰時每小時只有 60 次額度，抓不完全部專案。');
  process.exit(1);
}

const started = Date.now();
const gh = createClient({ token, base: process.env.GITHUB_API_URL });
const { boards, filled, failed } = await runDaily({
  gh,
  stateDir: STATE,
  outFile: join(ROOT, 'site', 'data', 'boards.json'),
  // 兩邊都有的話，用 data/summaries.json 裡的，所以想改哪一則就寫在那裡
  summaries: { ...await loadJson(join(STATE, 'summaries.json')), ...await loadJson(join(ROOT, 'data', 'summaries.json')) },
  historyBudget: Number(process.env.HISTORY_BUDGET) || undefined,
});

const used = gh.used();
const share = (n) => `${((n / boards.tracked) * 100).toFixed(1)}%`;
const report = [
  `追蹤專案 ${boards.tracked} 個`,
  `涵蓋率 昨日 ${share(boards.covered['1d'])}、7 天 ${share(boards.covered['7d'])}、30 天 ${share(boards.covered['30d'])}`,
  `昨日新增最多 ${boards.gain['1d'].slice(0, 3).join('、') || '（還沒有資料）'}`,
  `昨日爬最快 ${boards.climb['1d'].slice(0, 3).join('、') || '（還沒有資料）'}`,
  `回補歷史 ${filled} 個，失敗 ${failed} 個`,
  `API 用量 搜尋 ${used.search} 次、一般 ${used.core} 次`,
  `花費 ${((Date.now() - started) / 60000).toFixed(1)} 分鐘`,
];
console.log(report.join('\n'));
// 在 GitHub Actions 的執行頁面上顯示同一份摘要
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report.map((x) => `- ${x}`).join('\n') + '\n');
