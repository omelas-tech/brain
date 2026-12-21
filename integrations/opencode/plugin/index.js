/**
 * Brain Memory for OpenCode, as an npm package.
 *
 * The plugin is `brain-memory.js`, the same file that can be copied into an
 * OpenCode or Kilo plugin folder. Copied there, it tells its host from the
 * folder name. Installed from npm it sits in a package cache whose path says
 * nothing reliable, so this entry states the host.
 *
 * One default export serves both plugin interfaces: OpenCode 1 calls
 * `server`, OpenCode 2 reads `id` and calls `setup`.
 */
import plugin from "./brain-memory.js";

const HOST = "opencode";
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const server = (input, options) => plugin.server(input, { host: HOST, ...(isRecord(options) ? options : {}) });

const setup = (ctx) => {
  // OpenCode 1 calls every function on the export; the plugin answers that call itself.
  if (!isRecord(ctx) || !isRecord(ctx.session)) return plugin.setup(ctx);
  const options = { host: HOST, ...(isRecord(ctx.options) ? ctx.options : {}) };
  // The context may be more than a plain object, so it is extended, not copied.
  return plugin.setup(Object.create(ctx, { options: { value: options, enumerable: true } }));
};

export default { id: plugin.id, server, setup };
