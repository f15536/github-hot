// Gemini 用戶端：負責額度、重試、逾時。沒有相依套件。
// 想換成別家 AI，只要另外寫一個同樣有 ask() 的檔案，再改 summarize.mjs 裡的一行。
// 文件：https://aistudio.google.com/docs/interactions-overview

import { Unavailable } from './summaries.mjs';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const MAX_TRIES = 4;

export function createGemini({
  key,
  model = 'gemini-3.5-flash-lite',
  deadline = Infinity, // 過了這個時間就不再等額度
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  log = console.log,
}) {
  let until = 0; // 被限流時，所有請求一起等到這個時間
  let strikes = 0; // 連續幾輪被限流，有一個請求成功就歸零
  let used = 0;

  // 回傳符合 schema 的物件
  async function ask({ system, input, schema }) {
    const body = JSON.stringify({
      model,
      system_instruction: system,
      input,
      store: false, // 每次都是獨立的問題，不需要 Google 保存對話
      generation_config: { thinking_level: 'low', max_output_tokens: 2000 }, // 上限包含思考用掉的部分
      response_format: { type: 'text', mime_type: 'application/json', schema },
    });

    let tries = 0;
    for (;;) {
      while (now() < until) {
        if (until > deadline) throw new Unavailable('時間用完了');
        await sleep(until - now());
      }
      used++;
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Api-Revision': '2026-05-20', 'x-goog-api-key': key },
        body,
        signal: AbortSignal.timeout(60_000),
      }).catch(() => null);
      const reply = await res?.json().catch(() => null);
      if (res?.ok && reply) { strikes = 0; return read(reply); }

      const status = res && !res.ok ? res.status : 0; // 0 代表連不上、逾時，或回應斷在一半
      const error = readError(reply, key);
      if (status === 429) {
        if (error.daily) throw new Unavailable('Gemini 今天的額度用完了');
        if (now() < until) continue; // 同一輪送出的其他請求已經記過一次了
        if (++strikes >= MAX_TRIES) throw new Unavailable('Gemini 一直說請求太頻繁');
        const wait = 60_000 * 2 ** (strikes - 1); // 限制是以分鐘計算的，所以至少等一分鐘
        until = now() + wait;
        log(`Gemini 說請求太頻繁，等 ${wait / 1000} 秒`);
      } else if (status === 0 || status === 408 || status === 409 || status >= 500) {
        if (++tries === MAX_TRIES) throw new Error(status ? `Gemini 暫時有問題（${status}）` : '連不上 Gemini');
        await sleep(2 ** tries * 1000);
      } else if (error.key || [401, 402, 403, 404].includes(status) || /failed_precondition/i.test(error.code)) {
        throw new Unavailable(explain(status, error, model));
      } else {
        throw new Error(`Gemini 回應 ${status} ${error.code}：${error.message}`); // 例如內容被安全規則擋下
      }
    }
  }

  return { ask, model, used: () => used };
}

function read(reply) {
  if (reply.status !== 'completed') throw new Error(`Gemini 沒有寫完（${reply.errors?.[0]?.code || reply.status}）`);
  const text = (reply.steps ?? [])
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? [])
    .map((part) => part.text ?? '')
    .join('');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Gemini 的回答不是 JSON');
  }
}

// 錯誤有兩種格式。文件上寫的是 {error:{code:'quota_exceeded',message}}；
// 但在金鑰、額度這一關就被擋下時，實際收到的是 [{error:{code:400,status,message,details}}]。
function readError(reply, key) {
  const error = (Array.isArray(reply) ? reply[0] : reply)?.error ?? {};
  const all = JSON.stringify(error);
  return {
    code: typeof error.code === 'string' ? error.code : error.status ?? '',
    // 公開 repo 的執行紀錄誰都看得到，所以遮掉金鑰和專案編號
    message: String(error.message ?? '').replaceAll(key, '***').replace(/\d{6,}/g, '***').replace(/\s+/g, ' ').slice(0, 200),
    // 要等 15 分鐘以上才能再試的，一定不是每分鐘的限制
    daily: /quota_exceeded|PerDay|per day/i.test(all) || Number(all.match(/"retryDelay":"(\d+)/)?.[1]) > 900,
    key: /API_KEY_INVALID|API key/i.test(all),
    verify: /VERIFICATION_REQUIRED|must be verified/i.test(all),
  };
}

function explain(status, error, model) {
  if (error.verify) return 'Google 要求先驗證專案：打開 https://aistudio.google.com/projects ，按 Verify project';
  const reason =
    status === 404 ? `沒有 ${model} 這個模型，可能已經停用`
    : status === 402 ? '的儲值餘額用完了'
    : error.key || status === 401 ? '不接受這組金鑰，請確認 GEMINI_API_KEY'
    : '不讓這個專案使用';
  return `Gemini ${reason}（${status} ${error.code}：${error.message}）`;
}
