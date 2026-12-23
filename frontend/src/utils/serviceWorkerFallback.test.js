import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const workerSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../public/service-worker.js'),
  'utf8'
);

function makeRequest(url, { method = 'GET', accept = '' } = {}) {
  return {
    url,
    method,
    headers: {
      get: (name) => (name.toLowerCase() === 'accept' ? accept || null : null),
    },
  };
}

function makeCache({ entries = {}, matchImpl } = {}) {
  const store = new Map(Object.entries(entries));
  return {
    match: vi.fn(async (request) => {
      if (matchImpl) return matchImpl(request);
      const key = typeof request === 'string' ? request : request.url;
      return store.get(key);
    }),
    put: vi.fn(async (request, response) => {
      const key = typeof request === 'string' ? request : request.url;
      store.set(key, response);
    }),
  };
}

function loadWorker({ caches, fetchImpl } = {}) {
  const listeners = {};
  const self = {
    addEventListener: (type, handler) => {
      listeners[type] = handler;
    },
    skipWaiting: vi.fn(),
    clients: {
      claim: vi.fn(),
      matchAll: vi.fn().mockResolvedValue([]),
    },
  };
  const fetch = fetchImpl || vi.fn().mockRejectedValue(new Error('offline'));
  const context = {
    self,
    caches,
    fetch,
    Response,
    URL,
    console: { warn: vi.fn(), error: vi.fn() },
    importScripts: () => {
      throw new Error('unavailable');
    },
    Promise,
    setTimeout,
    clearTimeout,
  };
  context.globalThis = context;
  vm.runInNewContext(workerSource, context);

  const dispatchFetch = (request) => {
    let responsePromise;
    listeners.fetch({
      request,
      respondWith: (value) => {
        responsePromise = value;
      },
    });
    return responsePromise;
  };

  return { listeners, dispatchFetch, fetch };
}

async function expectOfflineResponse(response, expectedType) {
  expect(response).toBeInstanceOf(Response);
  expect(response.status).toBe(503);
  expect(response.headers.get('x-openprep-offline')).toBe('true');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-type')).toContain(expectedType);
}

describe('service worker offline fallback responses', () => {
  it('returns a JSON 503 response for uncached metadata requests while offline', async () => {
    const cache = makeCache();
    const caches = {
      open: vi.fn().mockResolvedValue(cache),
      match: vi.fn().mockResolvedValue(undefined),
    };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(
      makeRequest('https://app.test/api/syllabus', { accept: 'application/json' })
    );

    await expectOfflineResponse(response, 'application/json');
    expect(await response.json()).toEqual({
      success: false,
      offline: true,
      error: 'Network connection unavailable. Operating in offline mode.',
    });
  });

  it('returns cached metadata immediately when available', async () => {
    const cached = new Response('cached syllabus', { status: 200 });
    const cache = makeCache({ matchImpl: vi.fn().mockResolvedValue(cached) });
    const caches = { open: vi.fn().mockResolvedValue(cache), match: vi.fn() };
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    const { dispatchFetch } = loadWorker({ caches, fetchImpl });

    const response = await dispatchFetch(makeRequest('https://app.test/api/syllabus'));

    expect(response).toBe(cached);
    expect(await response.text()).toBe('cached syllabus');
  });

  it('returns JSON fallback when metadata cache access fails and network is offline', async () => {
    const caches = {
      open: vi.fn().mockRejectedValue(new Error('storage unavailable')),
      match: vi.fn().mockRejectedValue(new Error('storage unavailable')),
    };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(makeRequest('https://app.test/api/subjects'));

    await expectOfflineResponse(response, 'application/json');
  });

  it('returns a JSON 503 response for uncached API requests while offline', async () => {
    const caches = {
      open: vi.fn(),
      match: vi.fn().mockResolvedValue(undefined),
    };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(
      makeRequest('https://app.test/api/quizzes', { accept: 'application/json' })
    );

    await expectOfflineResponse(response, 'application/json');
    expect((await response.json()).offline).toBe(true);
  });

  it('falls back to cached API responses while offline', async () => {
    const cached = new Response(JSON.stringify({ decks: [] }), { status: 200 });
    const caches = { open: vi.fn(), match: vi.fn().mockResolvedValue(cached) };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(makeRequest('https://app.test/api/quizzes'));

    expect(response).toBe(cached);
  });

  it('returns JSON fallback when API cache lookup fails while offline', async () => {
    const caches = {
      open: vi.fn(),
      match: vi.fn().mockRejectedValue(new Error('cache unavailable')),
    };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(makeRequest('https://app.test/api/quizzes'));

    await expectOfflineResponse(response, 'application/json');
  });

  it('preserves successful API network responses', async () => {
    const network = new Response(JSON.stringify({ ok: true }), { status: 200 });
    const cache = makeCache();
    const caches = {
      open: vi.fn().mockResolvedValue(cache),
      match: vi.fn().mockResolvedValue(undefined),
    };
    const fetchImpl = vi.fn().mockResolvedValue(network);
    const { dispatchFetch } = loadWorker({ caches, fetchImpl });

    const response = await dispatchFetch(makeRequest('https://app.test/api/quizzes'));

    expect(response).toBe(network);
    await Promise.resolve();
    expect(cache.put).toHaveBeenCalled();
  });

  it('returns a valid 503 text response for uncached non-HTML assets while offline', async () => {
    const caches = { open: vi.fn(), match: vi.fn().mockResolvedValue(undefined) };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(
      makeRequest('https://app.test/assets/app.js', { accept: '*/*' })
    );

    await expectOfflineResponse(response, 'text/plain');
    expect(await response.text()).toContain('not available offline');
  });

  it('returns cached static assets without hitting the network', async () => {
    const cached = new Response('console.log("cached")', { status: 200 });
    const caches = { open: vi.fn(), match: vi.fn().mockResolvedValue(cached) };
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    const { dispatchFetch } = loadWorker({ caches, fetchImpl });

    const response = await dispatchFetch(makeRequest('https://app.test/assets/app.js'));

    expect(response).toBe(cached);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('serves a cached app shell for offline HTML navigation', async () => {
    const shell = new Response('<html><body>OpenPrep shell</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
    const caches = {
      open: vi.fn(),
      match: vi.fn(async (request) =>
        typeof request === 'string' && request === '/index.html' ? shell : undefined
      ),
    };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(
      makeRequest('https://app.test/dashboard', { accept: 'text/html,application/xhtml+xml' })
    );

    expect(response).toBe(shell);
  });

  it('returns a valid 503 HTML response when offline navigation has no cached shell', async () => {
    const caches = { open: vi.fn(), match: vi.fn().mockResolvedValue(undefined) };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(
      makeRequest('https://app.test/dashboard', { accept: 'text/html,application/xhtml+xml' })
    );

    await expectOfflineResponse(response, 'text/html');
    expect(await response.text()).toContain('You are offline');
  });

  it('returns an offline navigation fallback when cache lookups throw', async () => {
    const caches = {
      open: vi.fn(),
      match: vi.fn().mockRejectedValue(new Error('cache unavailable')),
    };
    const { dispatchFetch } = loadWorker({ caches });

    const response = await dispatchFetch(
      makeRequest('https://app.test/dashboard', { accept: 'text/html' })
    );

    await expectOfflineResponse(response, 'text/html');
  });

  it('turns non-Response network results into offline fallbacks', async () => {
    const caches = { open: vi.fn(), match: vi.fn().mockResolvedValue(undefined) };
    const { dispatchFetch } = loadWorker({
      caches,
      fetchImpl: vi.fn().mockResolvedValue(undefined),
    });

    const staticResponse = await dispatchFetch(makeRequest('https://app.test/assets/app.css'));
    const apiResponse = await dispatchFetch(makeRequest('https://app.test/api/quizzes'));

    await expectOfflineResponse(staticResponse, 'text/plain');
    await expectOfflineResponse(apiResponse, 'application/json');
  });

  it('does not intercept non-GET requests', () => {
    const caches = { open: vi.fn(), match: vi.fn() };
    const { dispatchFetch } = loadWorker({ caches });

    const response = dispatchFetch(makeRequest('https://app.test/api/quizzes', { method: 'POST' }));

    expect(response).toBeUndefined();
    expect(caches.match).not.toHaveBeenCalled();
  });
});
