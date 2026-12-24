import Header from "../components/Header";
import Footer from "../components/Footer";
import PageShell from "../components/PageShell";

export const metadata = {
  title: "Security — Brain Memory",
  description:
    "Security policy for Brain Memory — how to report a vulnerability, and how the local-first plugin, Brain Cloud, and the Brain connector protect your data.",
  alternates: { canonical: "/security" },
};

export default function SecurityPage() {
  return (
    <div className="min-h-dvh">
      <Header />

      <PageShell title="Security" meta="last updated · december 2026" current="security">

        <div className="space-y-8 text-[var(--text-secondary)] leading-relaxed text-[0.9375rem]">
          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              Reporting a vulnerability
            </h2>
            <p>
              If you discover a security vulnerability, please report it privately by email to{" "}
              <a
                href="mailto:support@omelas.tech"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                support@omelas.tech
              </a>
              . Please do <strong className="text-[var(--text-primary)]">not</strong> open a public
              GitHub issue for security reports. You should receive a response within 48 hours.
              Include a description of the issue, steps to reproduce, and the potential impact.
            </p>
            <p className="mt-3">
              A machine-readable contact is published at{" "}
              <a
                href="/.well-known/security.txt"
                className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded"
              >
                /.well-known/security.txt
              </a>
              , and the canonical policy lives in{" "}
              <a
                href="https://github.com/omelas-tech/brain/blob/main/SECURITY.md"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                SECURITY.md
              </a>
              .
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              Memory-poisoning defense
            </h2>
            <p>
              Because Brain reloads stored memories into the model, a memory absorbed from untrusted
              content — an email, a web page, a tool result — is an injection vector. Brain treats{" "}
              <em>where a memory came from</em> as a first-class property and implements all five{" "}
              <a
                href="https://genai.owasp.org/"
                className="text-[var(--accent-text)] hover:underline"
                target="_blank"
                rel="noopener noreferrer"
              >
                OWASP ASI06
              </a>{" "}
              defense layers: origin ceilings that stop untrusted content from pinning or
              entrenching, trust-weighted recall, a write-time lint for instruction-shaped payloads,{" "}
              <strong className="text-[var(--text-primary)]">quarantine</strong> of untrusted writes
              for review, anomaly detection (<code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">brain audit</code>),
              and an append-only audit log with one-command rollback. Because memories are plain files, Brain additionally records a <strong className="text-[var(--text-primary)]">SHA-256 baseline</strong> of every memory at write time, so <code className="text-[var(--accent-text)]">brain audit</code> also detects edits made outside any write path — the one poisoning route the write-path defenses are blind to. See{" "}
              <a
                href="/docs/concepts/provenance-trust/"
                className="text-[var(--accent-text)] hover:underline"
              >
                Provenance &amp; Trust
              </a>
              .
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">Local-first by default</h2>
            <p>
              By default, your memories are plain files in{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">~/.brain/</code>{" "}
              on your own disk and never leave it. The hosted{" "}
              <strong className="text-[var(--text-primary)]">Brain Cloud</strong> sync hub and the{" "}
              <strong className="text-[var(--text-primary)]">Brain connector</strong> are entirely
              opt-in. If you never enable a sync provider, nothing is ever sent to external servers,
              and the smallest attack surface is the one you get out of the box. Automatic sync is off
              until you turn it on for a device.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              Encryption for Git &amp; export sync
            </h2>
            <p>
              When you sync to a Git remote or an export file, memory files can be encrypted with{" "}
              <strong className="text-[var(--text-primary)]">AES-256-GCM</strong> using a
              passphrase you provide (key derived with PBKDF2-SHA512, 100K iterations). Brain Memory{" "}
              <strong className="text-[var(--text-primary)]">never stores credentials</strong> — Git
              sync relies on your existing SSH keys or Git credential helpers.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              How the hosted service protects your data
            </h2>
            <p>
              When you choose to use Brain Cloud or the connector, your data is protected in depth:
            </p>
            <ul className="list-disc pl-5 space-y-1.5 mt-3">
              <li>
                <strong className="text-[var(--text-primary)]">Encrypted at rest.</strong> Brains in
                Brain Cloud are encrypted on disk with AES-256-GCM using a per-user key wrapped by
                Google Cloud KMS (EU-hosted); the key material never leaves KMS. A stolen disk,
                backup, or snapshot yields no readable memories.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">No plaintext on the connector.</strong>{" "}
                The connector holds each user&apos;s working copy in RAM only (a tmpfs) and purges it
                on an idle timeout, at session end, and on restart — it is never written to the
                connector&apos;s disk.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Encrypted in transit.</strong> All
                traffic to Brain Cloud and the connector is HTTPS/TLS. Requests to the connector
                travel through Cloudflare&apos;s network, which decrypts them in memory to pass them
                on to our server in Germany over a second TLS connection, and does not keep their
                content.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Strict tenant isolation.</strong> Every
                request is authorized against the authenticated account; one account can never read or
                overwrite another&apos;s brain.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Revocable sessions.</strong> CLI
                sessions use rotating refresh tokens with automatic reuse detection — a replayed token
                revokes the whole session family. Log out one device or all devices at any time, and
                revoke the connector in the AI app you connected.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Verified-identity sign-in.</strong>{" "}
                Login is Google OAuth via Firebase; account-linking requires a verified email.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Two-factor sign-in (2FA, optional).</strong>{" "}
                An account can ask for a six-digit code from an authenticator app at every sign-in,
                on the dashboard and on the connector&apos;s sign-in page. Turning it on or off
                signs out every other session. Recovery codes are stored only as keyed hashes, and
                a recovery takes a code and a link sent to the account&apos;s address. Once it is
                on, a session that did not give a code cannot delete the account, approve a
                command-line login, change the subscription or use shared brains in the dashboard.
                See{" "}
                <a href="/docs/advanced/two-factor-sign-in" className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2">
                  how it works
                </a>
                .
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Least privilege.</strong> The connector
                runs as an unprivileged, sandboxed service (systemd hardening: no new privileges,
                read-only filesystem, private tmp).
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">External check.</strong> INITE runs a
                passive MCP security check of the connector at{" "}
                <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">mcp.brainmemory.ai</code>,
                covering what any client can see without signing in, such as TLS, sign-in metadata,
                and response headers. It is not a full audit. The badge shows the result on the date
                printed on it; the{" "}
                <a
                  href="https://inite.ai/en/mcp-check/mcp.brainmemory.ai/mcp"
                  className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  current report on inite.ai
                </a>{" "}
                lists every check.
                {/* Served locally so the page makes no third-party request; refresh the file after a new check. */}
                <img
                  src="/mcp-security-badge.svg"
                  alt="MCP security: grade A, 23 of 33 checks judged, 12 December 2026"
                  width={256}
                  height={20}
                  loading="lazy"
                  className="mt-2 block"
                />
              </li>
            </ul>
            <p className="mt-3">
              Because recall runs server-side, this is server-side encryption at rest, not
              end-to-end encryption — the service necessarily processes your memories in memory to
              score them. If you require that no server ever sees your memories in plaintext, keep
              your brain local-only (the default) or use Git/export sync with a passphrase.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              Supply-chain posture
            </h2>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong className="text-[var(--text-primary)]">No runtime dependencies.</strong> The{" "}
                <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">brain-memory</code>{" "}
                package is pure file I/O with no third-party runtime deps, minimizing the supply-chain
                attack surface.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">No telemetry.</strong> The package
                collects no usage data or analytics and operates entirely offline.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">No AI provider keys.</strong> Brain
                does not store OpenAI, Anthropic or other model keys, on your machine or in Brain
                Cloud. Recall and scoring call no model, and your own agent does the
                writing.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Few credentials.</strong> Git sync
                uses your existing Git/SSH authentication. If you log in to Brain Cloud, its session
                tokens are kept in a file only your user account can read, and are left out of
                exports and sync.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Independent analysis.</strong> Every
                published release is scanned by Socket for supply-chain risk, maintenance, and
                license issues. See the{" "}
                <a
                  href="https://socket.dev/npm/package/brain-memory"
                  className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  current report on socket.dev
                </a>
                .
              </li>
            </ul>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">Supported versions</h2>
            <p>
              Security fixes are shipped against the current{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">0.1.x</code>{" "}
              release line. See the{" "}
              <a
                href="/docs/reference/changelog"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                changelog
              </a>{" "}
              for what has shipped.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">Contact</h2>
            <p>
              <a
                href="mailto:support@omelas.tech"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                support@omelas.tech
              </a>
            </p>
          </section>
        </div>
      </PageShell>

      <Footer />
    </div>
  );
}
