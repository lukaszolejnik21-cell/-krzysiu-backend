import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const MAX_UPSTREAM_RESPONSE_BYTES = 1024 * 1024;

function send(res, status, value, requestId, extraHeaders = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-request-id': requestId,
    ...extraHeaders,
  });
  res.end(body);
}

function sameSecret(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

function parseBearer(req) {
  const value = req.headers.authorization;
  if (typeof value !== 'string') return '';
  const match = /^Bearer\s+([^\s]+)$/i.exec(value.trim());
  return match?.[1] ?? '';
}

async function readJson(req, maxBytes) {
  const rawLength = req.headers['content-length'];
  const contentLength = rawLength === undefined ? null : Number(rawLength);
  if (contentLength !== null && Number.isFinite(contentLength) && contentLength > maxBytes) {
    req.resume();
    const error = new Error('BODY_TOO_LARGE');
    error.code = 'BODY_TOO_LARGE';
    throw error;
  }
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      tooLarge = true;
      continue;
    }
    if (!tooLarge) chunks.push(chunk);
  }
  if (tooLarge) {
    const error = new Error('BODY_TOO_LARGE');
    error.code = 'BODY_TOO_LARGE';
    throw error;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('INVALID_JSON');
    error.code = 'INVALID_JSON';
    throw error;
  }
}

async function readTextLimited(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('UPSTREAM_RESPONSE_TOO_LARGE');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}

function cleanMessages(incoming) {
  if (!Array.isArray(incoming) || incoming.length < 1 || incoming.length > 40) {
    return { error: 'Wymagana jest lista od 1 do 40 wiadomości.' };
  }
  const messages = [];
  for (const item of incoming) {
    if (!item || !['user', 'assistant'].includes(item.role) ||
      typeof item.content !== 'string' || !item.content.trim() || item.content.length > 12_000) {
      return { error: 'Nieprawidłowy format wiadomości.' };
    }
    messages.push({ role: item.role, content: item.content.trim() });
  }
  if (messages[messages.length - 1].role !== 'user') {
    return { error: 'Ostatnia wiadomość musi pochodzić od użytkownika.' };
  }
  return { messages };
}

export function createApp({
  accessTokens = [], apiKey = '', baseUrl = 'https://api.openai.com/v1',
  model = 'gpt-4.1-mini', maxOutputTokens = 1200,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES, requestsPerMinute = 30,
  maxConcurrentRequests = 8, upstreamTimeoutMs = 85_000,
  fetchImpl = fetch, now = Date.now,
} = {}) {
  if (!Array.isArray(accessTokens)) throw new Error('accessTokens musi być listą tokenów.');
  const tokens = [...new Set(accessTokens.filter((token) => typeof token === 'string' && token.length >= 32))];
  if (tokens.length === 0 || tokens.length !== accessTokens.filter((token) => typeof token === 'string' && token.length >= 32).length) {
    throw new Error('Brak poprawnego tokenu dostępu (minimum 32 znaki).');
  }
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1) throw new Error('maxBodyBytes musi być dodatnią liczbą całkowitą.');
  if (!Number.isInteger(requestsPerMinute) || requestsPerMinute < 1) throw new Error('requestsPerMinute musi być dodatnią liczbą całkowitą.');
  if (!Number.isInteger(maxConcurrentRequests) || maxConcurrentRequests < 1) throw new Error('maxConcurrentRequests musi być dodatnią liczbą całkowitą.');
  if (!Number.isInteger(upstreamTimeoutMs) || upstreamTimeoutMs < 1000 || upstreamTimeoutMs > 120_000) {
    throw new Error('upstreamTimeoutMs musi mieścić się w zakresie 1000–120000 ms.');
  }
  if (typeof model !== 'string' || !model.trim() || model.length > 128) throw new Error('LLM_MODEL musi być niepustym tekstem do 128 znaków.');
  const parsedBase = new URL(baseUrl);
  if (!['http:', 'https:'].includes(parsedBase.protocol) || parsedBase.username || parsedBase.password) {
    throw new Error('LLM_BASE_URL musi być poprawnym adresem HTTP(S), bez danych logowania w URL.');
  }
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  const safeMaxOutput = Number.isFinite(Number(maxOutputTokens))
    ? Math.min(4000, Math.max(128, Math.trunc(Number(maxOutputTokens)))) : 1200;
  const buckets = new Map();
  let activeRequests = 0;

  function authenticate(req) {
    const supplied = parseBearer(req);
    if (!supplied) return null;
    let matched = null;
    for (const token of tokens) if (sameSecret(supplied, token)) matched = token;
    return matched;
  }

  function rateAllowed(token) {
    const nowMs = now();
    const key = crypto.createHash('sha256').update(token).digest('hex');
    const bucket = buckets.get(key) || { start: nowMs, count: 0 };
    if (nowMs - bucket.start >= 60_000 || nowMs < bucket.start) {
      bucket.start = nowMs;
      bucket.count = 0;
    }
    bucket.count += 1;
    buckets.set(key, bucket);
    if (buckets.size > 2000) {
      for (const [bucketKey, value] of buckets) {
        if (nowMs - value.start > 120_000 || nowMs < value.start) buckets.delete(bucketKey);
      }
    }
    const allowed = bucket.count <= requestsPerMinute;
    const retryAfter = Math.max(1, Math.ceil((bucket.start + 60_000 - nowMs) / 1000));
    return { allowed, retryAfter };
  }

  const server = http.createServer(async (req, res) => {
    const requestId = crypto.randomUUID();
    let pathname;
    try { pathname = new URL(req.url || '/', 'http://localhost').pathname; }
    catch { return send(res, 400, { error: 'Nieprawidłowy adres żądania.' }, requestId); }
    if (req.method === 'GET' && pathname === '/health') {
      return send(res, 200, { ok: true, service: 'krzysiu-backend' }, requestId);
    }
    if (req.method !== 'POST' || pathname !== '/v1/chat') {
      return send(res, 404, { error: 'Nie znaleziono endpointu.' }, requestId);
    }
    const accessToken = authenticate(req);
    if (!accessToken) return send(res, 401, { error: 'Nieprawidłowy token dostępu.' }, requestId);
    const rate = rateAllowed(accessToken);
    if (!rate.allowed) return send(res, 429,
      { error: 'Limit zapytań. Spróbuj ponownie później.', requestId }, requestId,
      { 'retry-after': String(rate.retryAfter) });
    const contentType = req.headers['content-type'] || '';
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return send(res, 415, { error: 'Wymagany jest Content-Type: application/json.' }, requestId);
    }
    let body;
    try { body = await readJson(req, maxBodyBytes); }
    catch (error) {
      const tooLarge = error?.code === 'BODY_TOO_LARGE';
      return send(res, tooLarge ? 413 : 400,
        { error: tooLarge ? 'Żądanie jest zbyt duże.' : 'Nieprawidłowy JSON.' }, requestId);
    }
    const validated = cleanMessages(body?.messages);
    if (validated.error) return send(res, 400, { error: validated.error }, requestId);
    if (!apiKey) return send(res, 503, { error: 'Backend nie ma skonfigurowanego klucza dostawcy LLM.' }, requestId);
    if (activeRequests >= maxConcurrentRequests) {
      return send(res, 503, { error: 'Backend jest zajęty. Spróbuj ponownie za chwilę.' }, requestId, { 'retry-after': '5' });
    }
    activeRequests += 1;
    try {
      const upstream = await fetchImpl(`${normalizedBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{
            role: 'system',
            content: 'Jesteś Krzysiu, prywatnym asystentem użytkownika. Odpowiadaj po polsku, konkretnie i uczciwie. Nie twierdź, że wykonałeś działania na telefonie, jeśli nie zostały rzeczywiście wykonane przez dostępne narzędzia.',
          }, ...validated.messages.slice(-30)],
          max_tokens: safeMaxOutput, temperature: 0.6,
        }),
        signal: AbortSignal.timeout(upstreamTimeoutMs),
      });
      let data = {};
      try {
        const raw = await readTextLimited(upstream, MAX_UPSTREAM_RESPONSE_BYTES);
        data = JSON.parse(raw);
      } catch {
        return send(res, 502, { error: 'Dostawca zwrócił nieprawidłową lub zbyt dużą odpowiedź.' }, requestId);
      }
      if (!upstream.ok) {
        const safe = upstream.status === 401 || upstream.status === 403
          ? 'Dostawca odrzucił klucz API backendu.' : `Dostawca LLM zwrócił błąd HTTP ${upstream.status}.`;
        return send(res, 502, { error: safe }, requestId);
      }
      const reply = data?.choices?.[0]?.message?.content;
      if (typeof reply !== 'string' || !reply.trim()) return send(res, 502, { error: 'Dostawca zwrócił pustą odpowiedź.' }, requestId);
      return send(res, 200, { reply: reply.trim(), model }, requestId);
    } catch (error) {
      const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return send(res, timeout ? 504 : 502,
        { error: timeout ? 'Przekroczono czas oczekiwania na model.' : 'Nie udało się połączyć z dostawcą LLM.' }, requestId);
    } finally { activeRequests -= 1; }
  });
  server.requestTimeout = 90_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

function loadConfig(env = process.env) {
  const configuredTokens = (env.APP_ACCESS_TOKENS || '').split(',').map((token) => token.trim()).filter(Boolean);
  if (env.APP_ACCESS_TOKEN?.trim()) configuredTokens.push(env.APP_ACCESS_TOKEN.trim());
  const uniqueTokens = [...new Set(configuredTokens)];
  if (uniqueTokens.length === 0 || uniqueTokens.some((token) => token.length < 32)) {
    throw new Error('APP_ACCESS_TOKENS (lub starszy APP_ACCESS_TOKEN) musi zawierać tokeny o długości co najmniej 32 znaków.');
  }
  return {
    accessTokens: uniqueTokens, apiKey: env.LLM_API_KEY || '',
    baseUrl: env.LLM_BASE_URL || 'https://api.openai.com/v1',
    model: env.LLM_MODEL || 'gpt-4.1-mini',
    maxOutputTokens: env.MAX_OUTPUT_TOKENS || 1200,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = loadConfig();
    const port = Number(process.env.PORT || 8787);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT musi być liczbą z zakresu 1–65535.');
    const server = createApp(config);
    server.listen(port, '0.0.0.0', () => {
      console.log(`Krzysiu backend działa na porcie ${port}; model=${config.model}; tokeny=${config.accessTokens.length}`);
    });
  } catch (error) {
    console.error(`BŁĄD KONFIGURACJI: ${error.message}`);
    process.exit(1);
  }
}
