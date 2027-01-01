// 歷史資料的讀寫。全部放在 state/ 資料夾：
//   snapshots/2026-12-31T2317Z.csv.gz  每次執行時所有專案的 star 數（id,stars）
//   creators/2026-12-31T2317Z.csv      每次執行時的追蹤者人數（類型,id,人數）
//   backfill.json.gz                   從 star history API 推算的過去 star 數
//   boards.json                        最近一次算好的榜單
//   summaries.json                     AI 寫過的中文摘要，寫過就不再重寫

import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

export const DAY = 86_400_000;
const KEEP_DAYS = 35; // 榜單要用 30 天，多留幾天應付漏跑

const stamp = (at) => new Date(at).toISOString().slice(0, 16).replace(':', '') + 'Z';
function parseStamp(name) {
  const m = name.match(/^(\d{4}-\d\d-\d\d)T(\d\d)(\d\d)Z\.csv/);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`) : null;
}

async function listStamped(dir) {
  if (!existsSync(dir)) return [];
  return (await readdir(dir)).map((name) => ({ name, at: parseStamp(name) })).filter((f) => f.at !== null).sort((a, b) => a.at - b.at);
}

async function put(file, content) {
  await writeFile(file + '.tmp', content);
  await rename(file + '.tmp', file);
}

export async function loadJson(file) {
  return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : null;
}

export const saveJson = (file, value) => put(file, JSON.stringify(value));

export async function loadState(dir) {
  const snapshots = [];
  for (const { name, at } of await listStamped(join(dir, 'snapshots'))) {
    const stars = new Map();
    for (const line of gunzipSync(await readFile(join(dir, 'snapshots', name))).toString().split('\n')) {
      const comma = line.indexOf(',');
      if (comma > 0) stars.set(Number(line.slice(0, comma)), Number(line.slice(comma + 1)));
    }
    if (!stars.size) throw new Error(`快照是空的：${name}`);
    snapshots.push({ at, stars });
  }

  const creators = [];
  for (const { name, at } of await listStamped(join(dir, 'creators'))) {
    const followers = new Map();
    for (const line of (await readFile(join(dir, 'creators', name), 'utf8')).split('\n')) {
      const [kind, id, n] = line.split(',');
      if (n) followers.set(`${kind}:${id}`, Number(n));
    }
    creators.push({ at, followers });
  }

  const backfillFile = join(dir, 'backfill.json.gz');
  const backfill = existsSync(backfillFile)
    ? new Map(Object.entries(JSON.parse(gunzipSync(await readFile(backfillFile)))).map(([id, v]) => [Number(id), v]))
    : new Map();
  return { snapshots, creators, backfill, boards: await loadJson(join(dir, 'boards.json')) };
}

// 全部算完才呼叫。中途失敗就不會動到舊資料。
export async function saveState(dir, { at, repos, creators, backfill, boards }) {
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await mkdir(join(dir, 'creators'), { recursive: true });

  const rows = [...repos.values()].sort((a, b) => a.id - b.id).map((r) => `${r.id},${r.stars}`);
  await put(join(dir, 'snapshots', stamp(at) + '.csv.gz'), gzipSync(rows.join('\n') + '\n', { level: 9 }));

  if (creators) {
    const lines = Object.entries(creators).flatMap(([kind, list]) => list.map((c) => `${kind},${c.id},${c.followers}`));
    await put(join(dir, 'creators', stamp(at) + '.csv'), lines.join('\n') + '\n');
  }

  const oldest = at - KEEP_DAYS * DAY;
  const kept = Object.fromEntries([...backfill].filter(([, v]) => v.at >= oldest));
  await put(join(dir, 'backfill.json.gz'), gzipSync(JSON.stringify(kept), { level: 9 }));
  await saveJson(join(dir, 'boards.json'), boards);

  for (const sub of ['snapshots', 'creators']) {
    for (const f of await listStamped(join(dir, sub))) if (f.at < oldest) await rm(join(dir, sub, f.name));
  }
}
