import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {requestDesign} from './provider.mjs';
import {makeQuota} from './quota.mjs';

const MAX_BODY = 8192;
const messages = {
  not_found:'接口不存在。', method:'请求方法不正确。', origin:'请从编辑器所在的页面发起生成。',
  media:'请使用 JSON 提交设计想法。', oversized:'设计想法过长，请缩短后重试。',
  invalid:'请填写 1 到 800 个字符的设计想法。', disabled:'此站点尚未配置 AI 服务。',
  busy:'另一个设计正在生成，请稍后再试。', quota:'AI 生成额度已用完，请稍后再试。',
  storage:'AI 额度记录暂时不可用。', provider:'AI 暂未返回可用设计，请稍后再试。',
  timeout:'AI 设计生成超时，请稍后再试。', internal:'AI 服务暂时不可用。'
};

class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

function reply(res, status, body) {
  if (res.destroyed) return;
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(body));
}

function sameOrigin(req, allowedOrigin) {
  const origin = req.headers.origin;
  const proto = req.headers['x-forwarded-proto'] ?? (req.socket.encrypted ? 'https' : 'http');
  if (typeof origin !== 'string' || !['https','http'].includes(proto) || !req.headers.host) return false;
  try {
    const expected = new URL(proto + '://' + req.headers.host);
    return expected.origin === origin && (!allowedOrigin || origin === allowedOrigin) &&
      !expected.username && !expected.password;
  } catch { return false; }
}

async function readIdea(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new ApiError(415,'media');
  if (Number(req.headers['content-length']) > MAX_BODY) throw new ApiError(413,'oversized');
  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    length += chunk.length;
    if (length > MAX_BODY) throw new ApiError(413,'oversized');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); }
  catch { throw new ApiError(400,'invalid'); }
  const idea = data?.idea;
  if (typeof idea !== 'string' || Object.keys(data).length !== 1 || !idea.trim() ||
      [...idea].length > 800 || /[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f]/u.test(idea)) throw new ApiError(400,'invalid');
  return idea.trim();
}

function limit(value, fallback, max) {
  const result = Number(value ?? fallback);
  if (!Number.isInteger(result) || result < 1 || result > max) throw new Error('Invalid AI quota limit');
  return result;
}

export function createAiServer({
  key = '', stateFile = '/state/quota.json', hourlyLimit = 4, dailyLimit = 12,
  now = Date.now, fetchImpl = fetch, timeoutMs = 210000, allowedOrigin = ''
} = {}) {
  if (allowedOrigin) {
    const url = new URL(allowedOrigin);
    if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error('Invalid public origin');
    allowedOrigin = url.origin;
  }
  const quota = makeQuota(stateFile, limit(hourlyLimit,4,1000), limit(dailyLimit,12,1000), now);
  let busy = false;
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === '/api/ai/status') {
        if (req.method !== 'GET') throw new ApiError(405,'method');
        let remaining;
        try { remaining = await quota.status(); } catch { throw new ApiError(503,'storage'); }
        return reply(res,200,{configured:Boolean(key),quota:remaining,busy});
      }
      if (req.url !== '/api/ai/theme') throw new ApiError(404,'not_found');
      if (req.method !== 'POST') throw new ApiError(405,'method');
      if (!sameOrigin(req, allowedOrigin)) throw new ApiError(403,'origin');
      const idea = await readIdea(req);
      if (!key) throw new ApiError(503,'disabled');
      if (busy) throw new ApiError(409,'busy');
      busy = true;
      try {
        let reserved;
        try { reserved = await quota.reserve(); } catch { throw new ApiError(503,'storage'); }
        if (!reserved) throw new ApiError(429,'quota');
        const signal = AbortSignal.timeout(timeoutMs);
        let result;
        try { result = await requestDesign(idea, key, fetchImpl, signal); }
        catch { throw new ApiError(signal.aborted ? 504 : 502, signal.aborted ? 'timeout' : 'provider'); }
        return reply(res,200,result);
      } finally { busy = false; }
    } catch (error) {
      // Never log request headers, prompts, generated content, or provider errors.
      const known = error instanceof ApiError;
      const code = known ? error.code : 'internal';
      if (!req.readableEnded && !req.destroyed) req.resume();
      reply(res,known ? error.status : 500,{error:messages[code], code});
      if (!known || error.status >= 500) console.warn('AI request failed:',code);
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.maxConnections = 64;
  return server;
}

async function loadKey() {
  try {
    const value = (await readFile('/run/secrets/ai_provider_key','utf8')).trim();
    if (value) return value;
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Cannot read AI provider secret');
  }
  return process.env.ROUTEMUX_API_KEY?.trim() || '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createAiServer({
    key:await loadKey(), stateFile:process.env.AI_STATE_FILE || '/state/quota.json',
    hourlyLimit:process.env.AI_HOURLY_LIMIT, dailyLimit:process.env.AI_DAILY_LIMIT,
    allowedOrigin:process.env.AI_PUBLIC_ORIGIN
  });
  server.listen(8081,'0.0.0.0',() => console.log('AI service listening on port 8081'));
}
