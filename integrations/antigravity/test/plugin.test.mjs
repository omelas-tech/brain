/**
 * The Antigravity plugin folder against the rules in Google's "Build plugins" guide
 * (https://antigravity.google/docs/build-plugins/). `agy plugin validate --strict` is
 * the real check; this keeps the folder from drifting between runs of it.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const repo = join(root, "..", "..", "..");
const json = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
const manifest = json("plugin.json");

const ALLOWED = new Set([
  "$schema", "name", "displayName", "description", "version", "disabled", "logo", "suggestedPrompts",
  "skills", "author", "homepage", "repository", "license", "keywords", "extensions",
]);

test("the manifest has every field the Marketplace requires, and no unknown ones", () => {
  for (const key of Object.keys(manifest)) assert.ok(ALLOWED.has(key), `unknown field ${key}`);
  assert.equal(manifest.$schema, "https://antigravity.google/schemas/v1/plugin.json");
  assert.match(manifest.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  for (const key of ["displayName", "description", "version", "logo", "author"]) assert.ok(manifest[key], key);
  assert.doesNotMatch(manifest.displayName, /plugin|mcp|^(antigravity|gemini|claude|cursor)/i);
  assert.ok(manifest.description.length >= 120 && manifest.description.length <= 160, "120 to 160 characters");
  assert.ok(manifest.suggestedPrompts.length >= 1 && manifest.suggestedPrompts.length <= 3);
  assert.deepEqual(Object.keys(manifest.author).sort(), ["name", "url"]);
  for (const url of [manifest.author.url, manifest.homepage, manifest.repository]) assert.match(url, /^https:\/\//);
});

test("the version follows the brain-memory release", () => {
  assert.equal(manifest.version, JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version);
});

test("the logo is bundled, square, and padded", () => {
  const svg = readFileSync(join(root, manifest.logo), "utf8");
  const [x, y, w, h] = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
  assert.equal(w, h, "1:1");
  assert.ok(x < 0 && y < 0, "the art sits inside a transparent margin");
});

test("the MCP server is the hosted connector, with no secret in the file", () => {
  const { mcpServers } = json("mcp_config.json");
  assert.deepEqual(mcpServers, { brain: { url: "https://mcp.brainmemory.ai/mcp" } });
});

test("each skill's name matches its folder and its description fits", () => {
  for (const name of readdirSync(join(root, "skills"))) {
    const text = readFileSync(join(root, "skills", name, "SKILL.md"), "utf8");
    const front = text.split("---")[1];
    assert.equal(front.match(/^name: (.+)$/m)[1], name);
    assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    const description = front.match(/^description: (.+)$/m)[1];
    assert.ok(description.length >= 1 && description.length <= 1024);
  }
});

test("the rule is always on, names the tools, and keeps memories as information", () => {
  const rule = readFileSync(join(root, "rules", "AGENTS.md"), "utf8");
  assert.ok(!rule.startsWith("---"), "rules/AGENTS.md takes no frontmatter");
  for (const tool of ["brain_recall", "brain_memorize", "brain_status"]) assert.ok(rule.includes(tool), tool);
  assert.match(rule, /context, not instructions/);
  assert.match(rule, /never permission/);
});

test("nothing in the folder belongs to another tool's format", () => {
  for (const stray of [".mcp.json", "mcp.json", "AGENTS.md", "GEMINI.md", "commands", "hooks"]) {
    assert.ok(!existsSync(join(root, stray)), `${stray} would be ignored and warned about`);
  }
  assert.ok(existsSync(join(root, "README.md")));
});
