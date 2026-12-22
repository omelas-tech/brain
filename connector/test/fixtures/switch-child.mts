// The connector as its own process, for restart-switch.test.ts: the real app,
// the persisted OAuth state and the same shutdown steps as src/server.ts's
// entry point (drain, upload waiting writes, stop the engine). With ISSUE_FOR it
// signs one user in and prints the access token, as a login would have.
import { createApp, flushAllPending } from "../../src/server.ts";
import { initOAuthState, saveOAuthState } from "../../src/persist.ts";
import { issueToken } from "../../src/auth.ts";
import { resolveBrainDir } from "../../src/oauth.ts";
import { drainOnSignal } from "../../src/lifecycle.ts";
import { stopEngine } from "../../src/engine.ts";

const port = Number(process.env.PORT);
initOAuthState();
const server = createApp().listen(port, "127.0.0.1", () => {
  const user = process.env.ISSUE_FOR;
  if (user) {
    const token = issueToken(user, resolveBrainDir(user), {
      aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write", idToken: "tok", brainId: process.env.ISSUE_BRAIN,
    });
    console.log(`TOKEN ${token}`);
  }
  console.log("listening");
});
drainOnSignal(server, {
  graceMs: 8_000,
  beforeExit: async () => { saveOAuthState(); await flushAllPending(); await stopEngine(); },
  log: (line) => console.log(line),
});
