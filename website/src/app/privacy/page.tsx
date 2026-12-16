import Header from "../components/Header";
import Footer from "../components/Footer";
import PageShell from "../components/PageShell";

export const metadata = {
  title: "Privacy Policy — Brain Memory",
  description:
    "Privacy policy for Brain Memory — the local-first plugin, the optional Brain Cloud sync hub, and the Claude connector.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return (
    <div className="min-h-dvh">
      <Header />

      <PageShell title="Privacy" meta="last updated · december 2026" current="privacy">

        <div className="space-y-8 text-[var(--text-secondary)] leading-relaxed text-[0.9375rem]">
          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">No tracking</h2>
            <p>
              This marketing site uses no tracking cookies, no analytics, and no
              third-party trackers, and collects no personal data. See{" "}
              <strong className="text-[var(--text-primary)]">Cookies &amp; browser storage</strong>{" "}
              below for the small amount of functional storage the optional Brain Cloud app uses.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">Local-first by default</h2>
            <p>
              By default, all memory data is stored locally in{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">~/.brain/</code>{" "}
              on your machine and never leaves it. Syncing is always opt-in: the{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">/brain:sync</code>{" "}
              feature can push your memories to a Git remote of your choosing, to a single
              encrypted export file, or to the optional hosted Brain Cloud (below). If you never
              enable a sync provider, nothing is ever sent to external servers.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              Brain Cloud &amp; the Claude connector
            </h2>
            <p>
              <a
                href="https://app.brainmemory.ai"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                Brain Cloud
              </a>{" "}
              (the optional hosted sync hub) and the{" "}
              <strong className="text-[var(--text-primary)]">Claude connector</strong> (a remote
              MCP server that lets Claude apps recall and write your memories) are entirely
              optional. When you choose to use them:
            </p>
            <ul className="list-disc pl-5 space-y-1.5 mt-3">
              <li>
                <strong className="text-[var(--text-primary)]">What we store:</strong> only the
                brain you sync and the minimum account identity needed to sign you in — your
                Google account or your email address, via Firebase authentication. A sync uploads
                your whole brain folder except the device&apos;s own state (sign-in tokens, local
                backups and signing keys): your Markdown memory files, their index, the links
                between memories, short session summaries, the audit log, the settings file, and
                the archive of forgotten memories. We do <strong>not</strong> collect your Claude conversations,
                chat history, prompts, or other files. The{" "}
                <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">brain_memorize</code>{" "}
                tool stores only the specific content you ask to remember — never the whole
                conversation.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Encrypted at rest.</strong> Brains
                in Brain Cloud are encrypted on disk with AES-256-GCM using a per-user key that is
                wrapped by Google Cloud KMS (the key is hosted in the EU). The connector keeps your
                working copy on an in-memory (RAM-backed) store and purges it after a period of
                inactivity, so it is not retained on the connector&apos;s disk.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Encrypted in transit.</strong> All
                traffic to Brain Cloud and the connector is HTTPS/TLS.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Strict isolation.</strong> Every
                request is authorized against the signed-in account; one account can never read
                or write another&apos;s brain.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Revocable access.</strong> Sessions
                use rotating tokens with reuse detection; you can log out one device or all
                devices, and revoke the connector&apos;s access from your Claude account, at any
                time.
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
              Where your data lives &amp; who processes it
            </h2>
            <p>
              Brain Cloud is hosted in the European Union, and your synced brains are stored and
              backed up within the EU. We rely on a small set of sub-processors, solely to operate
              the Service:
            </p>
            <ul className="list-disc pl-5 space-y-1.5 mt-3">
              <li>
                <strong className="text-[var(--text-primary)]">Contabo</strong> (Germany, EU) —
                server hosting for Brain Cloud and the connector.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Cloudflare</strong> — TLS/CDN and
                encrypted off-site backups (Cloudflare R2, EU-jurisdiction bucket). Backups contain
                only ciphertext.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Google Cloud KMS</strong> (EU) —
                manages the keys that encrypt your brains at rest; key material never leaves KMS.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Google Firebase Authentication</strong>{" "}
                — sign-in (your account identity only: your Google account, or your email address
                and password).
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Scaleway</strong> (France, EU) — delivers
                the emails that confirm your address or reset your password, and the getting-started
                email to new accounts. It receives your email address and the message.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Stripe</strong> — payment processing
                for paid subscriptions. We never see or store your full card details.
              </li>
            </ul>
            <p className="mt-3">
              Firebase and Stripe are global providers that may process limited data (your account
              identity; billing details) outside the EU. Where that happens, those transfers rely on
              the providers&apos; standard safeguards, such as the EU Standard Contractual Clauses and
              applicable adequacy decisions. We use no third-party advertising or analytics processors.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">Emails we send</h2>
            <p>
              Account emails, such as the links that confirm your address or reset your
              password, are part of the Service.
              In addition, if you create a Brain Cloud account after seeing our notice about it on the
              sign-up screen, we send{" "}
              <strong className="text-[var(--text-primary)]">one getting-started email</strong> after
              you connect your first AI tool. Its version depends on that tool. You can decline it on
              the sign-up screen or unsubscribe with the link in the email. We send it on the basis of
              our legitimate interest in helping new users begin, and you can object at any time. The
              email contains no tracking pixels or tracked links. In December 2026 we also sent one such
              email to accounts created before this notice existed. You can unsubscribe from it in the
              same way.
            </p>
            <p className="mt-3">
              For this we record which tool you connected first, and whether and when the email was
              sent. These records are deleted with your account. If you unsubscribe, or the email
              cannot be delivered, we keep a keyed hash of your address, not the address itself, so
              that we do not write to it again, also after the account is deleted.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">Server logs</h2>
            <p>
              Brain Cloud and the connector keep technical logs to run the Service securely and to find
              faults. They record requests, including IP addresses, and, for the connector, which tool
              was called, from which app, whether it worked and how long it took, with a pseudonymous
              account number. We do not log your memories or your queries.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              Cookies &amp; browser storage
            </h2>
            <p>
              The marketing site (brainmemory.ai) sets{" "}
              <strong className="text-[var(--text-primary)]">no cookies</strong> and runs no
              analytics; the only thing it stores in your browser is a small local flag remembering
              that you dismissed the privacy notice.
            </p>
            <p className="mt-3">
              The film on the home page is hosted on YouTube. The page makes no request to YouTube
              until you press play; the player then loads from YouTube&apos;s privacy-enhanced domain
              (youtube-nocookie.com), and YouTube&apos;s own privacy policy applies to it. No Brain
              Memory data goes to YouTube.
            </p>
            <p className="mt-3">
              The Brain Cloud dashboard uses only{" "}
              <strong className="text-[var(--text-primary)]">strictly necessary</strong> browser
              storage to work — your sign-in session (via Firebase), your theme preference and, until your
              account is confirmed, your answer about the getting-started email. None of
              it is used for tracking, advertising, or cross-site profiling, so no cookie-consent
              banner is required. We run no third-party analytics or tracking cookies anywhere.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              Retention, export &amp; deletion
            </h2>
            <p>
              Your memories are yours. You can export your entire brain to a single (optionally
              encrypted) file at any time with{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">/brain:sync export</code>
              , archive or forensically erase individual memories with{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">/brain:forget</code>
              , and delete a synced brain or your whole account from the Brain Cloud dashboard —
              which removes the stored brain from our systems. Deleting locally never requires the
              cloud, and deleting from the cloud never touches your local copy.
            </p>
            <p className="mt-3">
              Archiving and erasing are different. Archiving a memory with{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">/brain:forget</code>{" "}
              keeps it recoverable: it moves to an archive inside your brain, and if you sync, that
              archive is stored in Brain Cloud with the rest of your brain. To remove a memory from
              Brain Cloud, erase it (
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">/brain:forget --deep</code>
              , or the permanent-delete option) and sync. The memory then leaves your stored brain
              and, over the following syncs, the archive on your other devices. Brain Cloud keeps
              earlier versions of a synced brain so that a mistaken upload can be undone: the five
              most recent, and the first of each of the last 14 days. When a sync removes an erased
              memory, it also deletes those earlier versions. The memory can remain in our encrypted
              backups for up to 30 days.
            </p>
            <p className="mt-3">
              We keep your synced brain for as long as your account is active. When you delete a brain
              or your account, it is removed from our live systems right away and purged from our
              encrypted backups within 30 days (our backup-retention window). We may retain limited
              billing and account records longer where the law requires it (for example, tax and
              accounting obligations).
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">No telemetry</h2>
            <p>
              The{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">brain-memory</code>{" "}
              npm package collects no telemetry, usage data, or analytics. It operates entirely
              offline using local file I/O unless you turn on sync.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              Who&apos;s responsible &amp; your rights (GDPR)
            </h2>
            <p>
              <strong className="text-[var(--text-primary)]">Omelas</strong> (
              <a
                href="https://omelas.tech"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                omelas.tech
              </a>
              ), a sole proprietorship (eenmanszaak) established in the Netherlands
              (KvK&nbsp;98455303, VAT&nbsp;NL005331814B35), is the{" "}
              <strong className="text-[var(--text-primary)]">data controller</strong> for the personal
              data processed by Brain Cloud and the connector. We process that data to provide the
              Service you asked for (to perform our contract with you), and on the basis of your
              consent where that applies. We do not sell your data and do not use it to train models.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Registered address:</strong> Petrus
              Dondersstraat&nbsp;80, 5614&nbsp;AJ Eindhoven, The Netherlands.
            </p>
            <p className="mt-3">
              If you are in the EU/EEA, the GDPR gives you the right to:
            </p>
            <ul className="list-disc pl-5 space-y-1.5 mt-2">
              <li>access the personal data we hold about you and receive a copy;</li>
              <li>have inaccurate data corrected;</li>
              <li>have your data erased (the &ldquo;right to be forgotten&rdquo;);</li>
              <li>restrict or object to certain processing;</li>
              <li>
                receive your data in a portable format — the{" "}
                <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">/brain:sync export</code>{" "}
                command does exactly this on demand; and
              </li>
              <li>withdraw consent at any time, without affecting processing already carried out.</li>
            </ul>
            <p className="mt-3">
              You can exercise most of these yourself at any time — export your brain,{" "}
              <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">/brain:forget</code>{" "}
              a memory, or delete your brain or whole account from the Brain Cloud dashboard — or email
              us at{" "}
              <a
                href="mailto:support@omelas.tech"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                support@omelas.tech
              </a>{" "}
              and we will respond within 30 days. If you believe we have mishandled your data, you may
              also lodge a complaint with the Dutch data protection authority, the{" "}
              <a
                href="https://www.autoriteitpersoonsgegevens.nl/en"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                Autoriteit Persoonsgegevens
              </a>
              .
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
