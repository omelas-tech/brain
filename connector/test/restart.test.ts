// A restart must refuse no connection and drop no request in flight.
//
// In production systemd owns the listening socket (deploy/brain-connector.socket)
// and hands it to each new connector process. Here a second process holds the
// same socket without accepting, which is what systemd does between the old
// process and the new one. Pinned:
//   ① a request in flight when SIGTERM arrives is answered, and the process exits 0;
//   ② a request that arrives while nothing is accepting waits, and the next
//      process answers it;
//   ③ the socket variables are taken only by the process systemd named;
//   ④ the real connector leaves no engine worker behind when it exits.

import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inheritedListener } from "../src/lifecycle.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, "fixtures", "restart-child.mts");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function get(port: number, ms: number): Promise<{ status: number; pid: number }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: `/work?ms=${ms}`, agent: false }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, pid: JSON.parse(body).pid }));
    });
    req.on("error", reject);
  });
}

/** Start the child with the listening socket as fd 3, LISTEN_PID naming it (as systemd does). */
function start(listener: net.Server, hold: boolean): { child: ChildProcess; listening: Promise<void>; exited: Promise<number | null> } {
  const child = spawn("sh", ["-c", `LISTEN_PID=$$ LISTEN_FDS=1 exec "${process.execPath}" --import tsx "${CHILD}"`], {
    cwd: path.resolve(HERE, ".."),
    env: { ...process.env, ...(hold ? { HOLD_UNTIL_GO: "1" } : {}) },
    stdio: ["pipe", "pipe", "inherit", (listener as any)._handle],
  });
  const listening = new Promise<void>((resolve) => child.stdout!.on("data", (d) => { if (String(d).includes("listening")) resolve(); }));
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, listening, exited };
}

async function main() {
  // ③ first: pure parsing.
  assert.deepEqual(inheritedListener({ LISTEN_FDS: "1", LISTEN_PID: "42" }, 42), { fd: 3 });
  assert.equal(inheritedListener({ LISTEN_FDS: "1", LISTEN_PID: "41" }, 42), null, "meant for another process");
  assert.equal(inheritedListener({}, 42), null, "not socket-activated");
  assert.throws(() => inheritedListener({ LISTEN_FDS: "2", LISTEN_PID: "42" }, 42), /one listening socket/);
  const env: NodeJS.ProcessEnv = { LISTEN_FDS: "1", LISTEN_PID: "42", LISTEN_FDNAMES: "x" };
  inheritedListener(env, 42);
  assert.deepEqual(env, {}, "the variables are not left for child processes");

  const listener = net.createServer();
  await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
  const port = (listener.address() as net.AddressInfo).port;
  const first = start(listener, false);
  const next = start(listener, true); // holds the socket, accepts nothing yet
  await first.listening;
  // This process must not accept: only the children hold the socket from here on.
  await new Promise((r) => listener.close(r));

  // An open subscription must not hold the restart for the whole grace period.
  const stream = http.get({ host: "127.0.0.1", port, path: "/listen", agent: false });
  stream.on("error", () => undefined); // cut when the process exits
  await new Promise((r) => stream.on("response", r));

  // ① in flight across SIGTERM.
  const stopAt = Date.now() + 150;
  const inFlight = get(port, 500);
  await sleep(150);
  first.child.kill("SIGTERM");
  await sleep(100);
  // ② arrives while the old process is draining and the new one is not up.
  let waitingDone = false;
  const waiting = get(port, 0).then((r) => { waitingDone = true; return r; });
  const a = await inFlight;
  assert.equal(a.status, 200, "the request in flight was answered");
  assert.equal(a.pid, first.child.pid);
  assert.equal(await first.exited, 0, "the drained process exits cleanly");
  assert.ok(Date.now() - stopAt < 2_500, `an open subscription held the restart for ${Date.now() - stopAt}ms`);
  console.log("  ① SIGTERM mid-request: the request was answered, then the process exited 0 (an open subscription did not hold it)");

  await sleep(200);
  assert.equal(waitingDone, false, "nothing is accepting: the request waits (and was not refused)");
  next.child.stdin!.write("go\n");
  const b = await waiting;
  assert.equal(b.status, 200);
  assert.equal(b.pid, next.child.pid, "answered by the next process");
  console.log("  ② a request that arrived during the restart waited and was answered by the next process");
  console.log("  ③ the socket is taken only by the process systemd named; the variables are cleared");

  next.child.kill("SIGTERM");
  assert.equal(await next.exited, 0);

  // ④ the real server: its engine worker is gone by the time it exits.
  const srv = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: path.resolve(HERE, ".."),
    // Started as the entry point, the server reads connector/.env and takes from
    // it every variable that is not set here. Set empty, a developer's own store
    // and identity settings stay out of the test, as in restart-login.test.ts.
    env: {
      ...process.env, PORT: String(port), NODE_ENV: "test", CONNECTOR_STATE_DIR: "",
      CONNECTOR_IDP: "", CONNECTOR_DEV_AUTH: "", CONNECTOR_STORE: "", DEV_LOCAL_BRAIN: "",
      FIREBASE_API_KEY: "", FIREBASE_AUTH_DOMAIN: "", FIREBASE_PROJECT_ID: "",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((r) => srv.stdout!.on("data", (d) => { if (String(d).includes("MCP:")) r(); }));
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).stdout;
  const worker = ps.split("\n").map((l) => l.trim().split(/\s+/)).find((c) => Number(c[1]) === srv.pid && c.join(" ").includes("engine-worker"));
  assert.ok(worker, "the server started an engine worker");
  // Frozen, so it cannot leave on its own when the server goes: only a server that
  // waits for its workers is still there after the signal.
  const workerPid = Number(worker[0]);
  process.kill(workerPid, "SIGSTOP");
  const srvExited = new Promise<number | null>((r) => srv.on("exit", (code) => r(code)));
  srv.kill("SIGTERM");
  await sleep(400);
  assert.equal(srv.exitCode, null, "the server waits for its worker");
  process.kill(workerPid, "SIGCONT");
  assert.equal(await srvExited, 0);
  assert.throws(() => process.kill(workerPid, 0), "no worker outlives the server");
  console.log("  ④ the connector stops its engine worker before it exits");
  console.log("\n✅ RESTART: no connection refused, no request in flight dropped.");
}

main().catch((e) => { console.error("\n❌ restart test failed:", e); process.exit(1); });
