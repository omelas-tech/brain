#!/usr/bin/env node
/**
 * SessionEnd hook (Claude Code + Codex plugin hosts).
 *
 * Appends a session-boundary entry to ~/.brain/contexts.json so
 * context-dependent recall has a signal even when the model never reached a
 * wrap-up. A hook process only knows the boundary facts (host session id,
 * project, end time); the richer fields (topics, memories created/recalled,
 * notable unsaved) are written by the model itself when it detects a wrap-up.
 *
 * Codex gives SessionEnd hooks one second by default, so this stays in-process
 * and does a single read-modify-write. Output has no effect on the session.
 */

import { autoSync, brainDir, hasBrain, isMain, loadModule, projectFromInput, runHook } from "./lib.mjs";

// 100, not 20: at a few sessions a day, 20 entries was about three days of
// history, and `notable_unsaved` rotated out before anyone read it back.
export const MAX_CONTEXT_ENTRIES = 100;

/** Build the entry in the shape the prompt-based session-end contract uses. */
export function buildContextEntry(input, now = new Date()) {
  const record = input && typeof input === "object" ? input : {};
  const ended = now.toISOString();
  const stamp = ended.replace(/[-:.TZ]/g, "").slice(0, 14);
  const key = typeof record.session_id === "string" && record.session_id
    ? `-${record.session_id.replace(/[^\w.-]+/g, "_")}`
    : "";
  return {
    session_id: `${stamp}${key}`,
    started: ended,
    ended,
    project: projectFromInput(record),
    topics: [],
    task_type: "unknown",
    memories_created: [],
    memories_recalled: [],
    notable_unsaved: [],
    source: "session-end-hook",
  };
}

/** Pure append + trim over either `{sessions: [...]}` or a bare array. */
export function appendContextEntry(contexts, entry, max = MAX_CONTEXT_ENTRIES) {
  let sessions;
  let wrapped = null;
  if (Array.isArray(contexts)) sessions = contexts.slice();
  else if (contexts && typeof contexts === "object" && Array.isArray(contexts.sessions)) {
    wrapped = contexts;
    sessions = contexts.sessions.slice();
  } else sessions = [];
  sessions.push(entry);
  if (sessions.length > max) sessions = sessions.slice(sessions.length - max);
  return wrapped ? { ...wrapped, sessions } : { version: 1, sessions };
}

export function handleSessionEnd(input, options = {}) {
  if (!hasBrain()) return {};
  const im = options.indexManager || loadModule("src/index-manager.js");
  const entry = buildContextEntry(input, options.now);
  // The host allows this hook 1.5 seconds, so it cannot wait long for a writer.
  // If the brain stays busy the record is written all the same: this file holds
  // no memories, and not writing would lose the session for certain.
  const { withBrainLock } = loadModule("src/brain-lock.js");
  const save = () => im.writeContexts(appendContextEntry(im.readContexts(), entry));
  try {
    withBrainLock(brainDir(), save, { waitMs: options.lockWaitMs ?? 600 });
  } catch (err) {
    if (err.code !== "BRAIN_BUSY") throw err;
    save();
  }
  (options.autoSync || autoSync)("end");
  return {};
}

if (isMain(import.meta.url)) runHook("SessionEnd", handleSessionEnd);
