import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '../scripts/lib/github.mjs';
import { PERIODS } from '../scripts/lib/boards.mjs';
import { runDaily } from '../scripts/lib/pipeline.mjs';

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const START = Date.parse('2026-12-10T22:47:00Z');

const quiet = () => {};

export async function withState(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'github-hot-test-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

export const run = (fake, stateDir, extra = {}) => runDaily({
  gh: createClient({ token: 'test', fetch: fake.fetch, sleep: fake.sleep, now: fake.now, log: quiet }),
  stateDir, now: fake.now, log: quiet, ...extra,
});

// 和正確答案比對：overlap 是前 100 名抓對的比例，typical 是增加量誤差的中位數
export function compare(boards, fake, period, by) {
  const days = PERIODS[period];
  const truth = fake.truth(Date.parse(boards.updatedAt), days).filter((x) => x.gain >= boards.minGain[period]);
  const gainOf = new Map(truth.map((x) => [x.name, x.gain]));
  const best = truth.sort((a, b) => b[by] - a[by]).slice(0, 100).map((x) => x.name);
  const got = boards[by === 'gain' ? 'gain' : 'climb'][period];
  const errors = got.map((name) => {
    const mine = boards.repos[name].days.slice(-days).reduce((a, b) => a + b, 0);
    return Math.abs(mine - (gainOf.get(name) ?? 0)) / Math.max(50, mine);
  }).sort((a, b) => a - b);
  return { overlap: got.filter((n) => best.includes(n)).length / best.length, typical: errors[Math.floor(errors.length / 2)] };
}
