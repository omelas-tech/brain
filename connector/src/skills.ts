// MCP skills extension (`io.modelcontextprotocol/skills`, SEP-2640).
//
// Serves the brain's publishable skills to the host: `skills/list`,
// `skills/get`, and the files themselves through `resources/read` under
// `skill://`. Which skills qualify, and the exact bytes served, are decided by
// the core module src/skill-publish.js — this file only maps it onto MCP.
//
// The SDK's `SkillsExtension` owns the wire protocol (methods, capability,
// resource template, cache fields on 2026-07-28). This file supplies a
// `SkillSource` over the brain's own catalogue, built per request because
// every user has a different brain.
//
// Gated behind CONNECTOR_ENABLE_SKILLS=1 until a host has been seen to consume
// it end to end (see server.ts).

import { createRequire } from "node:module";
import { SkillsExtension, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";

const require = createRequire(import.meta.url);

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

interface SkillResource { uri: string; digest: string; size: number }
interface PublishedSkill {
  name: string;
  uri: string;
  frontmatter: { name: string; description: string };
  resources: SkillResource[];
}
interface Catalog { skills: PublishedSkill[]; withheld: { name: string; reason: string }[] }
interface PublishModule {
  buildSkillCatalog(projectRoot: string | undefined, opts: { brainDir: string }): Catalog;
  wireEntry(skill: PublishedSkill): Omit<PublishedSkill, "name">;
  findSkill(catalog: Catalog, uri: string): PublishedSkill | undefined;
  readSkillFile(catalog: Catalog, uri: string): { uri: string; mimeType: string; text: string } | undefined;
  CACHE: { ttlMs: number; cacheScope: "private" | "public" };
}

const publish = require("../../src/skill-publish.js") as PublishModule;

const toWire = (skill: PublishedSkill) => publish.wireEntry(skill) as unknown as Skill;

/**
 * Attach the skills extension to a per-request server. `catalog` is called
 * lazily on each request, after the caller has refreshed the brain working copy.
 * One page holds every entry: a brain holds tens of skills, not thousands.
 */
export function attachSkills(server: McpServer, catalog: () => Promise<Catalog>): void {
  const source: SkillSource = {
    async list({ cursor }) {
      // Every entry fits on one page, so no cursor is ever issued.
      if (cursor) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown cursor");
      return { skills: (await catalog()).skills.map(toWire) };
    },
    async get(uri) {
      const skill = publish.findSkill(await catalog(), uri);
      return skill ? toWire(skill) : undefined;
    },
    async read(uri) {
      const file = publish.readSkillFile(await catalog(), uri);
      return file ? { text: file.text, mimeType: file.mimeType } : undefined;
    },
  };
  // Skills are per-user: never cacheable across users.
  new SkillsExtension({ source, cacheHint: publish.CACHE }).attach(server);
}

/** Build the catalogue for one user's brain working copy. */
export function brainSkillCatalog(brainDir: string): Catalog {
  return publish.buildSkillCatalog(undefined, { brainDir });
}
