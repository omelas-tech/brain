import test from "node:test";
import assert from "node:assert/strict";
import { readKey, addresses, visible, changed, patient, send } from "./indexnow.mjs";

const page = (text, { title = "T", description = "D", build = "a1" } = {}) => `<html><head><title>${title}</title><meta name="description" content="${description}"/><script src="/_next/${build}.js"></script></head><body><header>menu ${build}</header><main class="x"><p>${text}</p><script>${build}</script></main></body></html>`;
const A = "https://brainmemory.ai/a/", B = "https://brainmemory.ai/b/", C = "https://brainmemory.ai/c/", D = "https://brainmemory.ai/d/";

test("the site has exactly one key file, and it holds its own name", () => assert.match(readKey(), /^[0-9a-f]{32}$/));

test("a new build of the same text is not a change; text, title and description are", () => {
  const before = visible(page("hello"));
  assert.equal(visible(page("hello", { build: "b2" })), before);
  for (const other of [page("hello you"), page("hello", { title: "U" }), page("hello", { description: "E" })]) assert.notEqual(visible(other), before);
});

test("an address that Cloudflare hides on the live page is not a change", () => {
  assert.equal(visible(page('write to <a href="mailto:support@example.com">support@example.com</a>')), visible(page('write to <a href="/cdn-cgi/l/email-protection#1"><span class="__cf_email__">[email&#160;protected]</span></a>')));
});

test("a code example built with or without colours is not a change", () => {
  assert.equal(visible(page("<code><span>id: mem_1</span></code>")), visible(page('<code><span style="a">id</span><span style="b">: </span><span style="c">mem_1</span></code>')));
  assert.notEqual(visible(page("<code><span>id: mem_1</span></code>")), visible(page("<code><span>id: mem_2</span></code>")));
});

test("lists new, changed and removed pages, and leaves out one that could not be read", async () => {
  const live = { [A]: page("same"), [B]: page("old") };
  const urls = await changed({
    newUrls: [A, B, C, D], oldUrls: [A, B, "https://brainmemory.ai/gone/"], built: (u) => page(u === B ? "new" : "same", { build: "b2" }),
    live: async (u) => { if (u === D) throw new Error("answered 503"); return live[u] ?? null; },
  });
  assert.deepEqual(urls, [B, C, "https://brainmemory.ai/gone/"]);
});

test("tries a failed page again, and gives up after three times", async () => {
  let n = 0;
  assert.equal(await patient(async () => { if (++n < 3) throw new Error("fetch failed"); return "ok"; }, { wait: 0 }), "ok");
  n = 0;
  await assert.rejects(patient(async () => { n++; throw new Error("fetch failed"); }, { wait: 0 }), /fetch failed/);
  assert.equal(n, 3);
});

test("reads the addresses of a sitemap", () => assert.deepEqual(addresses(`<url><loc>${A}</loc></url><url><loc>${B}</loc></url>`), [A, B]));

test("sends the pages with the key, once the key file is live", async () => {
  let reads = 0, sent;
  const said = await send([A, B], "k", { wait: async () => {}, fetchText: async () => (++reads < 3 ? null : "k\n"), post: async (url, o) => { sent = [url, JSON.parse(o.body)]; return { status: 202 }; } });
  assert.equal(reads, 3);
  assert.deepEqual(sent, ["https://api.indexnow.org/indexnow", { host: "brainmemory.ai", key: "k", urlList: [A, B] }]);
  assert.match(said, /202 for 2 pages/);
});

test("sends nothing without a change or without the key, and reports a refusal", async () => {
  const post = async () => ({ status: 403, text: async () => "bad key" }), wait = async () => {};
  assert.match(await send([], "k", { post: () => assert.fail("must not send") }), /nothing to send/);
  await assert.rejects(send([A], "k", { wait, fetchText: async () => null, post: () => assert.fail("must not send") }), /key file/);
  await assert.rejects(send([A], "k", { wait, fetchText: async () => "k", post }), /403: bad key/);
});
