// The connector as its own process, for shutdown-drain.test.ts: the real app and
// the entry point's own shutdown steps (shutdownSteps in src/server.ts). With
// ISSUE_FOR it signs one user in and prints the access token, as a login would have.
import { createApp, shutdownSteps } from "../../src/server.ts";
import { initOAuthState } from "../../src/persist.ts";
import { issueToken } from "../../src/auth.ts";
import { resolveBrainDir } from "../../src/oauth.ts";
import { drainOnSignal } from "../../src/lifecycle.ts";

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
drainOnSignal(server, shutdownSteps());
