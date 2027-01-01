// Tells Bing and the other search engines that use IndexNow which pages a release changed.
// (Google does not use it.) Cloudflare's own switch for this, Crawler Hints, sends nothing
// for a site that a Worker serves, as this one is.
//
//   node scripts/indexnow.mjs changed <file>   before the release: compares out/ with the live site
//   node scripts/indexnow.mjs send <file>      after the release: submits the addresses in <file>
//
// The key is public by design: search engines read it at https://brainmemory.ai/<key>.txt.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://brainmemory.ai";
const ENDPOINT = "https://api.indexnow.org/indexnow";

/** The key: the one file in public/ whose name is 32 hex digits and whose text is its own name. */
export function readKey(dir = path.join(ROOT, "public")) {
  const keys = fs.readdirSync(dir).filter((f) => /^[0-9a-f]{32}\.txt$/.test(f)).map((f) => f.slice(0, -4));
  if (keys.length !== 1) throw new Error(`expected one key file in public/, found ${keys.length}`);
  if (fs.readFileSync(path.join(dir, `${keys[0]}.txt`), "utf8") !== keys[0]) throw new Error("the key file does not hold its own name");
  return keys[0];
}

export const addresses = (sitemap) => [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

/**
 * What a reader or a search result sees of a page: title, description and the text of <main>.
 * The HTML itself differs in every build, and Cloudflare hides email addresses in the live one.
 * Spaces do not count: a code example is sometimes built with colours and sometimes without, which splits its words differently.
 */
export function visible(html) {
  const title = html.match(/<title>([^<]*)/)?.[1] ?? "", description = html.match(/<meta name="description" content="([^"]*)/)?.[1] ?? "";
  const main = html.match(/<main[\s\S]*<\/main>/)?.[0] ?? html;
  const text = main.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, " ")
    .replace(/\[email(?:&#160;|&nbsp;|\s)protected\]|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "@").replace(/\s+/g, "");
  return [title, description, text].join("\n");
}

/** The addresses that are new, changed or gone. `built` and `live` give a page's HTML; `live` gives null for a missing page. */
export async function changed({ newUrls, oldUrls, built, live }) {
  const out = oldUrls.filter((u) => !newUrls.includes(u)), queue = [...newUrls];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let u; (u = queue.shift()); ) {
      try { const before = await live(u); if (before === null || visible(before) !== visible(built(u))) out.push(u); }
      catch (e) { console.log(`not compared: ${u} (${e.message})`); }
    }
  }));
  return out.sort();
}

/** Tries again after a failure: a page that could not be read once would not be reported at all. */
export async function patient(f, { tries = 3, wait = 2000 } = {}) {
  for (let i = 1; ; i++) {
    try { return await f(); } catch (e) { if (i === tries) throw e; }
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { "cache-control": "no-cache" } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`answered ${r.status}`);
  return r.text();
}

export async function send(urls, key, { fetchText = get, post = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!urls.length) return "No page changed: nothing to send.";
  // The key file comes with the release itself, so the first time it can take a moment to appear.
  for (let i = 0; (await fetchText(`${SITE}/${key}.txt`).catch(() => null))?.trim() !== key; i++) {
    if (i === 5) throw new Error("the key file is not on the live site");
    await wait(5000);
  }
  const r = await post(ENDPOINT, { method: "POST", signal: AbortSignal.timeout(20000), headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: new URL(SITE).host, key, urlList: urls }) });
  if (r.status !== 200 && r.status !== 202) throw new Error(`IndexNow answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return `IndexNow answered ${r.status} for ${urls.length} page${urls.length === 1 ? "" : "s"}:\n${urls.join("\n")}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, file] = process.argv.slice(2);
  if (mode === "changed" && file) {
    const out = path.join(ROOT, "out");
    const urls = await changed({
      newUrls: addresses(fs.readFileSync(path.join(out, "sitemap.xml"), "utf8")), oldUrls: addresses((await patient(() => get(`${SITE}/sitemap.xml`))) ?? ""),
      built: (u) => fs.readFileSync(path.join(out, new URL(u).pathname, "index.html"), "utf8"), live: (u) => patient(() => get(u)),
    });
    fs.writeFileSync(file, JSON.stringify(urls));
    console.log(`${urls.length} pages differ from the live site${urls.length ? ":\n" + urls.join("\n") : "."}`);
  } else if (mode === "send" && file) {
    console.log(await send(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [], readKey()));
  } else {
    console.error("usage: indexnow.mjs changed|send <file>");
    process.exitCode = 1;
  }
}
