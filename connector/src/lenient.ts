// Read-only tools adjust a call that goes over a limit; they do not refuse it.
//
// A model that sends twelve phrasings where eight are allowed, or limit: 100
// where 25 is the most, wants a search. Refusing costs the user a failed call
// and a retry (measured: 8 s on 19 Dec 2026) and teaches the model nothing it
// can use. So for tools marked read-only the call runs with the argument cut
// to the limit, and the result ends with a note that says what was changed, so
// the model sends it right the next time.
//
// What is adjusted: a list or text that is too long, a number outside its
// range, and a whole number sent as text. Nothing else: a missing argument or
// one of the wrong kind is still refused, and so is everything on a tool that
// writes. The limits themselves are not restated here. They come from the
// validator's own findings, so the published schema stays the single source.
//
// One tool that writes is forgiven one thing (`Forgiven`, set where the tool is
// registered): brain_memorize, for how `type` and `origin` are spelled. Real apps
// send "Preference" or "fact", and refusing lost the whole memory. A value that
// differs only in case or spaces is read as the listed one. Any other value is
// left out, so the tool's default applies, and the result says so. It is never
// guessed: an origin that is not recognised must not become "user". Sizes and
// every other argument of a tool that writes are refused as before.
//
// Each adjustment is also logged, as sizes only (`also.items:12>8`): never a
// value. Those lines are the measurement of how models misuse the limits.

type Issue = { code?: unknown; path?: unknown; origin?: unknown; maximum?: unknown; minimum?: unknown; inclusive?: unknown; expected?: unknown; values?: unknown };

/**
 * Arguments whose value comes from a fixed list and may be spelled another way:
 * argument name → the default the tool uses when it is left out, and what the
 * list is called in the note. With `only`, nothing else is adjusted (a tool that writes).
 * `refused`: values that are still turned down, because storing the call under
 * the default would pass for doing what was asked.
 */
export interface Forgiven { only?: boolean; listed: Record<string, { fallback: string; of: string; refused?: string[] }> }
type Validated = { value?: unknown; issues?: readonly Issue[] };

export interface Adjustment {
  /** For the model, in the tool result. */
  note: string;
  /** For the journal: argument name and sizes, no value. */
  log: string;
  /** Only how a listed value was spelled: logged, nothing to tell the model. */
  quiet?: boolean;
  /** A listed value that was left out, not a limit that was passed. */
  listed?: boolean;
}

/** The first path segment, if it is one of our own argument names. */
export function argumentName(path: unknown): string | undefined {
  const first = Array.isArray(path) ? path[0] : undefined;
  const key = first && typeof first === "object" ? (first as { key?: unknown }).key : first;
  return typeof key === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(key) ? key : undefined;
}

/** A count that is safe to print: a whole number in a fixed range. */
export const count = (n: number) => (Number.isFinite(n) ? Math.max(-999_999, Math.min(999_999, Math.trunc(n))) : 0);

/** Where a path points: its parent container, the last key, and the value there. */
function locate(root: unknown, path: unknown): { parent: any; key: string | number; value: unknown } | undefined {
  if (!Array.isArray(path) || path.length === 0) return undefined;
  let parent: any = root;
  const keys = path.map((s) => (s && typeof s === "object" ? (s as { key?: unknown }).key : s));
  for (const k of keys.slice(0, -1)) {
    if (parent === null || typeof parent !== "object") return undefined;
    parent = parent[k as string | number];
  }
  if (parent === null || typeof parent !== "object") return undefined;
  const key = keys[keys.length - 1] as string | number;
  if (typeof key !== "string" && typeof key !== "number") return undefined;
  return { parent, key, value: parent[key] };
}

/** How big the value an issue points at is: items, characters, or the number itself. */
export function sizeAt(args: unknown, path: unknown): number | undefined {
  const at = locate(args, path);
  if (!at) return undefined;
  if (Array.isArray(at.value) || typeof at.value === "string") return at.value.length;
  if (typeof at.value === "number") return count(at.value);
  return undefined;
}

/** What kind of thing the value an issue points at is, as one fixed word. Never the value. */
export function kindAt(args: unknown, path: unknown): string | undefined {
  const at = locate(args, path);
  if (!at) return undefined;
  const v = at.value;
  if (v === undefined) return "missing";
  if (v === null) return "null";
  if (Array.isArray(v)) return "list";
  if (typeof v === "string") return "text";
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "boolean";
  return typeof v === "object" ? "object" : "other";
}

/** Change `args` in place so that one issue no longer applies. Undefined: this issue is not one we adjust. */
function adjust(args: unknown, issue: Issue, forgiven?: Forgiven): Adjustment | undefined {
  const name = argumentName(issue.path);
  const at = locate(args, issue.path);
  if (!name || !at) return undefined;
  const { parent, key, value } = at;
  // A value from a fixed list, for a top-level argument named in `forgiven`.
  const rule = Array.isArray(issue.path) && issue.path.length === 1 ? forgiven?.listed[name] : undefined;
  if (rule && issue.code === "invalid_value" && typeof value === "string" && Array.isArray(issue.values)) {
    const word = value.trim().toLowerCase();
    if (word !== value && issue.values.includes(word)) {
      parent[key] = word;
      return { note: "", log: `${name}.spelling`, quiet: true };
    }
    if (rule.refused?.includes(word)) return undefined;
    delete parent[key]; // left out: the tool's own default applies. Never a guess.
    return { note: `${name} was not one of the ${rule.of}, so "${rule.fallback}" was used`, log: `${name}.unlisted`, listed: true };
  }
  if (forgiven?.only) return undefined;
  const max = typeof issue.maximum === "number" ? issue.maximum : undefined;
  const min = typeof issue.minimum === "number" ? issue.minimum : undefined;

  if (issue.code === "too_big" && max !== undefined && issue.inclusive !== false) {
    if (Array.isArray(value) && Number.isInteger(max) && max >= 0) {
      parent[key] = value.slice(0, max);
      return { note: `${name}: used the first ${max} of ${value.length} entries`, log: `${name}.items:${value.length}>${max}` };
    }
    if (typeof value === "string" && Number.isInteger(max) && max >= 0) {
      parent[key] = value.slice(0, max);
      return { note: `${name}: an entry of ${value.length} characters was cut to ${max}`, log: `${name}.length:${value.length}>${max}` };
    }
    if (typeof value === "number") {
      parent[key] = max;
      return { note: `${name}: ${count(value)} is above the most allowed, used ${max}`, log: `${name}.value:${count(value)}>${max}` };
    }
  }
  if (issue.code === "too_small" && min !== undefined && issue.inclusive !== false && typeof value === "number") {
    parent[key] = min;
    return { note: `${name}: ${count(value)} is below the least allowed, used ${min}`, log: `${name}.value:${count(value)}<${min}` };
  }
  if (issue.code === "invalid_type" && (issue.expected === "number" || issue.expected === "int") && typeof value === "string" && /^-?\d{1,9}$/.test(value.trim())) {
    parent[key] = Number(value.trim());
    return { note: `${name}: sent as text, read as the number ${parent[key]}`, log: `${name}.text-number` };
  }
  return undefined;
}

const isPromise = (v: unknown): v is Promise<unknown> => !!v && typeof (v as { then?: unknown }).then === "function";

/**
 * Validate `args`; when the only things wrong are ones we adjust, adjust a copy
 * and validate that. Returns the validator's own answer either way: the first
 * one, untouched, whenever any problem is left that we do not adjust.
 */
export function validateLeniently(validate: (v: unknown) => unknown, args: unknown, forgiven?: Forgiven): { result: unknown; adjustments: Adjustment[] } {
  const first = validate(args);
  const none = { result: first, adjustments: [] };
  if (isPromise(first)) return none;
  let issues = (first as Validated | undefined)?.issues;
  if (!Array.isArray(issues) || issues.length === 0) return none;

  let copy: unknown;
  try { copy = structuredClone(args); } catch { return none; }
  const adjustments: Adjustment[] = [];
  // A fix can uncover the next problem ("100" becomes 100, which is too big).
  for (let pass = 0; pass < 3; pass++) {
    for (const issue of issues as Issue[]) {
      const done = adjust(copy, issue, forgiven);
      if (!done) return none;
      adjustments.push(done);
    }
    const again = validate(copy);
    if (isPromise(again)) return none;
    issues = (again as Validated | undefined)?.issues;
    if (!Array.isArray(issues) || issues.length === 0) return { result: again, adjustments: adjustments.slice(0, 12) };
  }
  return none;
}

/** The line added to a tool result when its call was adjusted. */
export function adjustmentNote(adjustments: Adjustment[]): string {
  const said = adjustments.filter((a) => !a.quiet);
  if (said.length === 0) return "";
  if (said.every((a) => a.listed)) return `Note: ${said.map((a) => a.note).join("; ")}.`;
  adjustments = said;
  return "Note: this call went over a limit of the tool's input schema. It was adjusted, not refused: " +
    adjustments.map((a) => a.note).join("; ") + ". Stay inside the limits on the next call.";
}

/**
 * A schema that validates leniently. Everything else about it (the published
 * JSON Schema above all) is the original's. `seen` is told about each adjusted
 * call, keyed by the validated arguments the tool handler will receive.
 */
export function lenientSchema<S extends object>(schema: S, seen: (validated: object, adjustments: Adjustment[]) => void, forgiven?: Forgiven): S {
  const std = (schema as { "~standard"?: { validate?: (v: unknown) => unknown } })["~standard"];
  if (!std || typeof std.validate !== "function") return schema;
  const lenient = Object.create(std, {
    validate: {
      enumerable: true,
      value: (v: unknown) => {
        const { result, adjustments } = validateLeniently(std.validate!.bind(std), v, forgiven);
        const value = (result as Validated | undefined)?.value;
        if (adjustments.length && value && typeof value === "object") seen(value, adjustments);
        return result;
      },
    },
  });
  return new Proxy(schema, { get: (target, prop) => (prop === "~standard" ? lenient : Reflect.get(target, prop, target)) });
}
