// MCP skills extension (`io.modelcontextprotocol/skills`, SEP-2640).
//
// Serves the brain's publishable skills to the host: `skills/list`,
// `skills/get`, and the files themselves through `resources/read` under
// `skill://`. Which skills qualify, and the exact bytes served, are decided by
// the core module src/skill-publish.js — this file only maps it onto MCP.
//
// The connector runs on the v1 TypeScript SDK, which has no skills support of
// its own. v1 lets a server declare `extensions` in its capabilities and handle
// any request method, so the extension is implemented here by hand. When the
// connector moves to the v2 SDK (`@modelcontextprotocol/server`), replace this
// file with a `SkillSource` over the same catalogue and `SkillsExtension.attach`.
//
// Gated behind CONNECTOR_ENABLE_SKILLS=1 until a host has been seen to consume
// it end to end (see server.ts).

import { createRequire } from "node:module";
import { z } from "zod";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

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

/** Capability fragment to merge into the server's capabilities. */
export const skillsCapabilities = {
  resources: {},
  extensions: { [SKILLS_EXTENSION]: {} },
};

const ListSkillsRequest = z.object({
  method: z.literal("skills/list"),
  params: z.object({ cursor: z.string().optional() }).passthrough().optional(),
});
const GetSkillRequest = z.object({
  method: z.literal("skills/get"),
  params: z.object({ uri: z.string() }).passthrough(),
});

// One page holds every entry: a brain holds tens of skills, not thousands.
// The extension allows an unpaged listing (no nextCursor).

/**
 * Attach the skills extension to a per-request server. `catalog` is called
 * lazily on each request, after the caller has refreshed the brain working copy.
 */
export function attachSkills(server: McpServer, catalog: () => Promise<Catalog>): void {
  const low = server.server;

  low.setRequestHandler(ListSkillsRequest, async (req) => {
    if (req.params?.cursor) throw new McpError(ErrorCode.InvalidParams, "Unknown cursor");
    const cat = await catalog();
    return { skills: cat.skills.map(publish.wireEntry), ...publish.CACHE };
  });

  low.setRequestHandler(GetSkillRequest, async (req) => {
    const cat = await catalog();
    const skill = publish.findSkill(cat, req.params.uri);
    if (!skill) throw new McpError(ErrorCode.InvalidParams, `Unknown skill: ${req.params.uri}`);
    return { skill: publish.wireEntry(skill), ...publish.CACHE };
  });

  server.registerResource(
    "brain-skill-file",
    new ResourceTemplate("skill://{+path}", { list: undefined }),
    { title: "Brain skill file", description: "A file of a skill published from the user's brain." },
    async (uri) => {
      const cat = await catalog();
      const file = publish.readSkillFile(cat, uri.href);
      if (!file) throw new McpError(ErrorCode.InvalidParams, `Unknown skill file: ${uri.href}`);
      return { contents: [{ uri: file.uri, mimeType: file.mimeType, text: file.text }], ...publish.CACHE };
    },
  );
}

/** Build the catalogue for one user's brain working copy. */
export function brainSkillCatalog(brainDir: string): Catalog {
  return publish.buildSkillCatalog(undefined, { brainDir });
}
