import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(
  new URL("../public/sw.js", import.meta.url),
  "utf8",
);
const origin = "http://localhost:4173";
type RequestLike = { url: string; method: string; mode: string };
type WorkerEvent = {
  request?: RequestLike;
  waitUntil: (value: Promise<unknown>) => void;
  respondWith: (value: Promise<Response>) => void;
};

function worker() {
  const stores = new Map<string, Map<string, Response>>();
  const installed: string[][] = [];
  const listeners = new Map<string, (event: WorkerEvent) => void>();
  const fetched: string[] = [];
  const deleted: string[] = [];
  let offline = false;
  let status = 200;
  let claimed = false;
  let skippedWaiting = false;
  let lastWaitCount = 0;
  const key = (request: string | RequestLike) =>
    new URL(typeof request === "string" ? request : request.url, origin).href;
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        addAll: async (paths: string[]) => {
          installed.push([...paths]);
          for (const path of paths)
            store.set(key(path), new Response(`cached:${path}`));
        },
        put: async (request: string | RequestLike, response: Response) => {
          store.set(key(request), response);
        },
        match: async (request: string | RequestLike) =>
          store.get(key(request))?.clone(),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => {
      deleted.push(name);
      return stores.delete(name);
    },
  };
  const self = {
    location: { origin },
    clients: {
      claim: async () => {
        claimed = true;
      },
    },
    skipWaiting: () => {
      skippedWaiting = true;
    },
    addEventListener: (name: string, listener: (event: WorkerEvent) => void) =>
      listeners.set(name, listener),
  };
  const context = vm.createContext({
    self,
    caches,
    URL,
    Response,
    fetch: async (request: RequestLike) => {
      fetched.push(request.url);
      if (offline) throw new Error("offline");
      return new Response(`network:${request.url}`, { status });
    },
  });
  vm.runInContext(source, context);
  const cacheName = vm.runInContext("CACHE", context) as string;
  async function dispatch(name: string, request?: RequestLike) {
    const waits: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    listeners.get(name)!({
      request,
      waitUntil: (value) => waits.push(value),
      respondWith: (value) => {
        response = value;
      },
    });
    lastWaitCount = waits.length;
    await Promise.all(waits);
    return response ? await response : undefined;
  }
  return {
    stores,
    installed,
    fetched,
    deleted,
    cacheName,
    caches,
    dispatch,
    setOffline: (value: boolean) => {
      offline = value;
    },
    setStatus: (value: number) => {
      status = value;
    },
    get claimed() {
      return claimed;
    },
    get skippedWaiting() {
      return skippedWaiting;
    },
    get lastWaitCount() {
      return lastWaitCount;
    },
  };
}

const request = (path: string, mode = "cors", method = "GET"): RequestLike => ({
  url: new URL(path, origin).href,
  mode,
  method,
});

test("service worker install precaches the shell and icon before becoming ready", async () => {
  const app = worker();
  await app.dispatch("install");
  assert.equal(app.skippedWaiting, true);
  assert.deepEqual(
    app.installed.map((paths) => [...paths]),
    [["/", "/icon.svg"]],
  );
  assert.equal(
    await (
      await app.caches.open(app.cacheName)
    )
      .match("/")
      .then((response) => response?.text()),
    "cached:/",
  );
});

test("offline navigation falls back to this app shell and uncached assets return a network error", async () => {
  const app = worker();
  await app.dispatch("install");
  app.setOffline(true);
  const navigation = await app.dispatch(
    "fetch",
    request("/schedule", "navigate"),
  );
  assert.equal(await navigation?.text(), "cached:/");
  const icon = await app.dispatch("fetch", request("/icon.svg"));
  assert.equal(await icon?.text(), "cached:/icon.svg");
  const missing = await app.dispatch("fetch", request("/missing.js"));
  assert.equal(missing?.type, "error");
  assert.equal(missing?.status, 0);
});

test("online responses are cached with an event lifetime and remain available offline", async () => {
  const app = worker();
  const url = "/assets/app-hash.js";
  const online = await app.dispatch("fetch", request(url));
  assert.equal(
    app.lastWaitCount,
    1,
    "cache writes extend the fetch event lifetime",
  );
  assert.equal(await online?.text(), `network:${origin}${url}`);
  app.setOffline(true);
  const cached = await app.dispatch("fetch", request(url));
  assert.equal(await cached?.text(), `network:${origin}${url}`);
});

test("cross-origin and non-GET requests are left to the browser", async () => {
  const app = worker();
  assert.equal(
    await app.dispatch("fetch", request("https://example.com/voice")),
    undefined,
  );
  assert.equal(
    await app.dispatch("fetch", request("/post", "cors", "POST")),
    undefined,
  );
  assert.equal(app.fetched.length, 0);
});

test("activation removes only obsolete Sobs shell caches and claims clients", async () => {
  const app = worker();
  await app.caches.open("unrelated-app-cache");
  await app.caches.open("sobs-shell-old-version");
  await app.caches.open(app.cacheName);
  await app.dispatch("activate");
  assert.deepEqual(app.deleted, ["sobs-shell-old-version"]);
  assert.deepEqual(
    [...app.stores.keys()].sort(),
    [app.cacheName, "unrelated-app-cache"].sort(),
  );
  assert.equal(app.claimed, true);
});

test("offline matching cannot serve a response from another app cache", async () => {
  const app = worker();
  const unrelated = await app.caches.open("unrelated-app-cache");
  await unrelated.put("/foreign.js", new Response("unrelated data"));
  app.setOffline(true);
  const response = await app.dispatch("fetch", request("/foreign.js"));
  assert.equal(response?.type, "error");
  const missingShell = await app.dispatch(
    "fetch",
    request("/schedule", "navigate"),
  );
  assert.equal(missingShell?.type, "error");
});

test("HTTP error responses are returned and do not replace a working cached asset", async () => {
  const app = worker();
  await app.dispatch("fetch", request("/assets/app.js"));
  app.setStatus(500);
  const failure = await app.dispatch("fetch", request("/assets/app.js"));
  assert.equal(failure?.status, 500);
  app.setOffline(true);
  const preserved = await app.dispatch("fetch", request("/assets/app.js"));
  assert.equal(await preserved?.text(), `network:${origin}/assets/app.js`);
});
