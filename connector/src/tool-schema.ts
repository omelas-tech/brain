// Tool input schemas, per protocol era.
//
// The Claude and ChatGPT directories reviewed the tool list as the v1 SDK
// produced it: JSON Schema draft-07, `additionalProperties: false` on every
// object with fields, and `execution.taskSupport: "forbidden"` on every tool.
// The v2 SDK with zod 4 emits draft 2020-12 without those two fields. On
// 2025-era requests (every client in a directory today) this module keeps the
// reviewed output byte for byte; 2026-07-28 requests get the SDK's own form.
// test/surface-snapshot.test.ts holds the reviewed output and fails on drift.
//
// Validation is zod's in both eras, so arguments are parsed exactly as before
// (unknown keys stripped, defaults applied).

import { z } from "zod";

export type Era = "legacy" | "modern";

/** What the v1 SDK declared on every tool. The v2 SDK does not emit it. */
export const LEGACY_EXECUTION = { taskSupport: "forbidden" } as const;

const DRAFT_07 = "http://json-schema.org/draft-07/schema#";

/** Mark every object that has fields as closed, as zod-to-json-schema did for v1. */
function closeObjects(node: any): void {
  if (!node || typeof node !== "object") return;
  if (node.type === "object" && node.properties && Object.keys(node.properties).length > 0) {
    node.additionalProperties = false;
  }
  for (const child of Object.values(node.properties ?? {})) closeObjects(child);
  if (node.items) closeObjects(node.items);
}

/** The draft-07 JSON Schema the v1 SDK emitted for a tool with these fields. */
export function legacyJsonSchema(shape: z.ZodRawShape): Record<string, unknown> {
  if (Object.keys(shape).length === 0) return { $schema: DRAFT_07, type: "object", properties: {} };
  const json = z.toJSONSchema(z.object(shape), { target: "draft-7", io: "input" }) as Record<string, unknown>;
  closeObjects(json);
  return json;
}

/**
 * A tool's input schema for the era being served. Legacy: zod validation with
 * the v1 JSON Schema advertised. Modern: the zod object as the SDK expects it.
 */
export function toolInput<S extends z.ZodRawShape>(shape: S, era: Era): z.ZodObject<S> {
  const schema = z.object(shape);
  if (era === "modern") return schema;
  const json = legacyJsonSchema(shape);
  const std = schema["~standard"];
  // Same validator, same types; only the advertised JSON Schema differs.
  const pinned = {
    "~standard": {
      vendor: std.vendor,
      version: std.version,
      validate: std.validate,
      jsonSchema: { input: () => json, output: () => json },
    },
  };
  return pinned as unknown as z.ZodObject<S>;
}
