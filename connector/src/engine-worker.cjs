// Engine worker — a long-lived child that runs the brain engine's CLI scripts
// (bin/recall.js, bin/review.js and the write commands) in-process, one job at a
// time.
//
// Starting a fresh Node process per tool call cost more than the recall itself.
// A worker loads the engine once and then serves jobs over IPC. Each job runs the
// script's exported main() exactly as the CLI would: BRAIN_DIR and argv are set
// for the job, console output is captured as the job's stdout/stderr, and
// process.exit() ends the job (not the worker) with that exit code.
//
// Isolation between users rests on two facts, both checked when this was
// written: the engine reads BRAIN_DIR on every call (getBrainDir), and no engine
// module keeps per-brain state at module level. Jobs never overlap within a
// worker (the parent sends one at a time), so one job's BRAIN_DIR cannot be seen
// by another. The parent recycles a worker after a bounded number of jobs.
//
// The one piece of per-brain state the engine does keep is the write lock
// (src/brain-lock.js): a command that stops early leaves its lock to be released
// when its process exits, and this process does not exit. So every job ends by
// releasing whatever it still holds; see releaseLocks below.
//
// A job may carry `input`: the text the command would read from stdin. It is
// passed to main(), which only bin/memorize.js takes.
//
// argv[2..]: absolute paths of the scripts this worker may run.

"use strict";

const path = require("node:path");
const util = require("node:util");

const allowed = new Set(process.argv.slice(2));
const realExit = process.exit.bind(process);
const realConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error };

class JobExit {
  constructor(code) { this.code = code; }
}

process.on("disconnect", () => realExit(0)); // parent gone: never outlive it

// Load the engine now rather than inside the first job. Loading only defines
// functions (each script runs main() only when it is the entry point); a script
// that fails to load here fails again, with its error reported, in the job.
for (const script of allowed) {
  try { require(script); } catch { /* reported by the first job */ }
}

// The engine's lock module, from the same checkout as the scripts (<root>/bin →
// <root>/src). Loaded through require, so it is the very instance they use.
function releaseLocks() {
  for (const script of allowed) {
    try {
      require(path.join(path.dirname(script), "..", "src", "brain-lock.js")).releaseAll();
      return;
    } catch { /* not this checkout's layout; try the next script */ }
  }
}

process.on("message", async (job) => {
  const out = [];
  const err = [];
  let code = 0;
  try {
    if (!job || !allowed.has(job.script)) throw new Error("script not allowed");
    const mod = require(job.script);
    if (typeof mod.main !== "function") throw new Error("script exports no main()");

    process.env.BRAIN_DIR = job.brainDir;
    process.argv = [process.execPath, job.script, ...job.args];
    process.exitCode = undefined;
    console.log = console.info = (...a) => { out.push(util.format(...a), "\n"); };
    console.warn = console.error = (...a) => { err.push(util.format(...a), "\n"); };
    process.exit = (c) => { throw new JobExit(c ?? process.exitCode ?? 0); };

    if (typeof job.input === "string") await mod.main(job.input); else await mod.main();
    code = process.exitCode ?? 0;
  } catch (e) {
    if (e instanceof JobExit) code = Number(e.code) || 0;
    else { code = 1; err.push(String((e && e.stack) || e), "\n"); }
  } finally {
    Object.assign(console, realConsole);
    process.exit = realExit;
    process.exitCode = undefined;
    delete process.env.BRAIN_DIR;
    releaseLocks();
  }
  process.send({ id: job && job.id, code, stdout: out.join(""), stderr: err.join("") });
});
