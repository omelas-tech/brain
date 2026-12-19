// The rule behind src/lenient.ts, on a plain schema: a size problem is adjusted
// on a copy, anything else is refused whole, and the schema that models and
// directories see is the original one. The end-to-end side (the note in the
// result, the journal line, tools that write staying strict) is in
// test/activity.test.ts.
import assert from "node:assert/strict";
import { z } from "zod";
import { adjustmentNote, lenientSchema, validateLeniently, type Adjustment } from "../src/lenient.js";
import { toolInput } from "../src/tool-schema.js";

const shape = {
  query: z.string(),
  also: z.array(z.string().min(1).max(5)).max(2).optional(),
  limit: z.number().int().min(1).max(25).default(10),
};
const strict = z.object(shape);
const check = (v: unknown) => strict["~standard"].validate(v);

{
  const input = { query: "q", also: ["abcdefgh", "b", "c"], limit: 0 };
  const { result, adjustments } = validateLeniently(check, input) as { result: any; adjustments: Adjustment[] };
  assert.equal(result.issues, undefined);
  assert.deepEqual(result.value, { query: "q", also: ["abcde", "b"], limit: 1 });
  assert.deepEqual(new Set(adjustments.map((a) => a.log)), new Set(["also.items:3>2", "also.length:8>5", "limit.value:0<1"]));
  assert.deepEqual(input, { query: "q", also: ["abcdefgh", "b", "c"], limit: 0 }, "the caller's own object is not changed");
  assert.ok(!/abcdefgh/.test(adjustmentNote(adjustments) + adjustments.map((a) => a.log).join()), "sizes only, never a value");
  console.log("  ✓ too many, too long, out of range: adjusted on a copy, reported in sizes");
}

{
  const { result, adjustments } = validateLeniently(check, { query: "q", limit: " 100 " }) as { result: any; adjustments: Adjustment[] };
  assert.equal(result.value.limit, 25);
  assert.deepEqual(adjustments.map((a) => a.log), ["limit.text-number", "limit.value:100>25"]);
  console.log("  ✓ a whole number sent as text is read, then brought into range");
}

for (const [why, input] of [
  ["a missing argument", { limit: 99 }],
  ["an argument of the wrong kind", { query: 7, limit: 99 }],
  ["an empty entry", { query: "q", also: [""] }],
  ["text that is not a whole number", { query: "q", limit: "ten" }],
  ["a number that is not whole", { query: "q", limit: 2.5 }],
  ["no arguments at all", undefined],
] as const) {
  const { result, adjustments } = validateLeniently(check, input) as { result: any; adjustments: Adjustment[] };
  assert.ok(result.issues?.length, `${why} is still refused`);
  assert.deepEqual(result.issues, (check(input) as any).issues, `${why}: the validator's own answer, untouched`);
  assert.equal(adjustments.length, 0, `${why}: nothing half-adjusted`);
}
console.log("  ✓ anything that is not a size problem refuses the whole call, as before");

{
  const { result, adjustments } = validateLeniently(check, { query: "q", limit: 5 }) as { result: any; adjustments: Adjustment[] };
  assert.deepEqual(result.value, { query: "q", limit: 5 });
  assert.equal(adjustments.length, 0);
  console.log("  ✓ a call inside the limits passes through untouched");
}

for (const era of ["legacy", "modern"] as const) {
  const original = toolInput(shape, era);
  const seen: Adjustment[][] = [];
  let key: object | undefined;
  const lenient = lenientSchema(original, (validated, adjustments) => { key = validated; seen.push(adjustments); });
  const published = (s: any) => JSON.stringify(s["~standard"].jsonSchema?.input?.() ?? z.toJSONSchema(s, { io: "input" }));
  assert.equal(published(lenient), published(original), `${era}: the published schema is the original's`);
  if (era === "modern") assert.ok(lenient instanceof z.ZodObject, "still a zod object for the SDK");
  const result: any = lenient["~standard"].validate({ query: "q", limit: 99 });
  assert.equal(result.value.limit, 25);
  assert.equal(seen.length, 1);
  assert.equal(key, result.value, "the adjustments are filed under the object the tool handler receives");
  lenient["~standard"].validate({ query: "q" });
  assert.equal(seen.length, 1, "a call inside the limits reports nothing");
}
console.log("  ✓ both protocol eras: same published schema, lenient validation");

console.log("\n✅ LENIENT: read-only tools adjust a call over a limit and say so; nothing else changes.");
