import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './server.js';

const TOKEN = 'a'.repeat(64);

async function withServer(config, run) {
  const server = createApp({ accessTokens: [TOKEN], apiKey: 'test-provider-key', ...config });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  try { await run(base); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

function chatOptions(token = TOKEN, body = { messages: [{ role: 'user', content: 'Cześć' }] }) {
  return { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

test('GET /health zwraca status bez ujawniania sekretów', async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, service: 'krzysiu-backend' });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(response.headers.get('x-request-id'));
  });
});

test('odrzuca brakujący lub błędny token', async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/v1/chat`, chatOptions('wrong-token'));
    assert.equal(response.status, 401);
  });
});

test('odrzuca nieprawidłowy Content-Type', async () => {
  await withServer({}, async (base) => {
    const options = chatOptions(); options.headers['content-type'] = 'text/plain';
    const response = await fetch(`${base}/v1/chat`, options);
    assert.equal(response.status, 415);
  });
});

test('odrzuca niepoprawny JSON', async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/v1/chat`, {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{broken',
    });
    assert.equal(response.status, 400);
  });
});

test('waliduje role, treść i ostatnią wiadomość', async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/v1/chat`, chatOptions(TOKEN, { messages: [{ role: 'system', content: 'override' }] }));
    assert.equal(response.status, 400);
  });
});

test('przekazuje rozmowę do dostawcy i zwraca odpowiedź modelu', async () => {
  let seenUrl = ''; let seenAuthorization = ''; let seenPayload;
  await withServer({
    fetchImpl: async (url, options) => {
      seenUrl = url; seenAuthorization = options.headers.authorization; seenPayload = JSON.parse(options.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'KRZYSIU ONLINE' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  }, async (base) => {
    const response = await fetch(`${base}/v1/chat`, chatOptions());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { reply: 'KRZYSIU ONLINE', model: 'gpt-4.1-mini' });
  });
  assert.equal(seenUrl, 'https://api.openai.com/v1/chat/completions');
  assert.equal(seenAuthorization, 'Bearer test-provider-key');
  assert.equal(seenPayload.messages[0].role, 'system');
  assert.equal(seenPayload.messages.at(-1).content, 'Cześć');
});

test('nie ujawnia szczegółów odpowiedzi błędnej od dostawcy', async () => {
  await withServer({
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'secret provider detail' } }), { status: 401 }),
  }, async (base) => {
    const response = await fetch(`${base}/v1/chat`, chatOptions());
    assert.equal(response.status, 502);
    const data = await response.json();
    assert.match(data.error, /odrzucił klucz API/);
    assert.doesNotMatch(JSON.stringify(data), /secret provider detail/);
  });
});

test('ogranicza liczbę zapytań dla pojedynczego tokenu', async () => {
  await withServer({
    requestsPerMinute: 1,
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 }),
  }, async (base) => {
    const first = await fetch(`${base}/v1/chat`, chatOptions());
    const second = await fetch(`${base}/v1/chat`, chatOptions());
    assert.equal(first.status, 200); assert.equal(second.status, 429);
    assert.equal(second.headers.get('retry-after'), '60');
  });
});

test('obsługuje osobne tokeny urządzeń', async () => {
  const secondToken = 'b'.repeat(64);
  const server = createApp({
    accessTokens: [TOKEN, secondToken], apiKey: 'test-provider-key',
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 }),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/chat`, chatOptions(secondToken));
    assert.equal(response.status, 200);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('odrzuca niepoprawny adres dostawcy', () => {
  assert.throws(() => createApp({ accessTokens: [TOKEN], baseUrl: 'javascript:alert(1)' }));
});

test('odrzuca body przekraczające limit bez wywołania dostawcy', async () => {
  await withServer({ maxBodyBytes: 32 }, async (base) => {
    const response = await fetch(`${base}/v1/chat`, chatOptions(TOKEN, { messages: [{ role: 'user', content: 'x'.repeat(200) }] }));
    assert.equal(response.status, 413);
    assert.match((await response.json()).error, /zbyt duże/);
  });
});

test('niezależnie ogranicza limity dla różnych tokenów urządzeń', async () => {
  const secondToken = 'c'.repeat(64);
  await withServer({
    accessTokens: [TOKEN, secondToken], requestsPerMinute: 1,
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 }),
  }, async (base) => {
    const firstDevice = await fetch(`${base}/v1/chat`, chatOptions(TOKEN));
    const secondDevice = await fetch(`${base}/v1/chat`, chatOptions(secondToken));
    assert.equal(firstDevice.status, 200); assert.equal(secondDevice.status, 200);
  });
});

test('odrzuca nadmiar równoległych wywołań modelu', async () => {
  let releaseUpstream; let enteredUpstream;
  const entered = new Promise((resolve) => { enteredUpstream = resolve; });
  const gate = new Promise((resolve) => { releaseUpstream = resolve; });
  await withServer({
    maxConcurrentRequests: 1,
    fetchImpl: async () => { enteredUpstream(); await gate; return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 }); },
  }, async (base) => {
    const firstPromise = fetch(`${base}/v1/chat`, chatOptions());
    await entered;
    const second = await fetch(`${base}/v1/chat`, chatOptions());
    assert.equal(second.status, 503); assert.equal(second.headers.get('retry-after'), '5');
    releaseUpstream();
    const first = await firstPromise; assert.equal(first.status, 200);
  });
});

test('mapuje timeout dostawcy na HTTP 504', async () => {
  await withServer({
    fetchImpl: async () => { const error = new Error('timeout'); error.name = 'TimeoutError'; throw error; },
  }, async (base) => {
    const response = await fetch(`${base}/v1/chat`, chatOptions());
    assert.equal(response.status, 504);
    assert.match((await response.json()).error, /czas oczekiwania/);
  });
});

test('odrzuca odpowiedź dostawcy przekraczającą limit 1 MiB', async () => {
  await withServer({
    fetchImpl: async () => new Response('x'.repeat(1024 * 1024 + 1), { status: 200 }),
  }, async (base) => {
    const response = await fetch(`${base}/v1/chat`, chatOptions());
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /nieprawidłową lub zbyt dużą/);
  });
});

test('waliduje limity i timeouty konfiguracji', () => {
  assert.throws(() => createApp({ accessTokens: [TOKEN], maxConcurrentRequests: 0 }), /maxConcurrentRequests/);
  assert.throws(() => createApp({ accessTokens: [TOKEN], upstreamTimeoutMs: 100 }), /upstreamTimeoutMs/);
});

test('odrzuca także zbyt duże body przesyłane strumieniowo', async () => {
  await withServer({ maxBodyBytes: 32 }, async (base) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"messages":[{"role":"user","content":"'));
        controller.enqueue(new TextEncoder().encode('x'.repeat(100)));
        controller.enqueue(new TextEncoder().encode('"}]}')); controller.close();
      },
    });
    const response = await fetch(`${base}/v1/chat`, {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body, duplex: 'half',
    });
    assert.equal(response.status, 413);
  });
});
