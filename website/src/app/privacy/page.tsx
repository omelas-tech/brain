import Header from "../components/Header";
import Footer from "../components/Footer";
import PageShell from "../components/PageShell";

export const metadata = {
  title: "Privacy Policy — Brain Memory",
  description:
    "Privacy policy for Brain Memory — the local-first plugin, the optional Brain Cloud sync hub, and the Brain connector.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return (
    <div className="min-h-dvh">
      <Header />

      <PageShell title="Privacy" meta="last updated january 2027" current="privacy">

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
              Brain Cloud &amp; the Brain connector
            </h2>
            <p>
              <a
                href="https://app.brainmemory.ai"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                Brain Cloud
              </a>{" "}
              (the optional hosted sync hub) and the{" "}
              <strong className="text-[var(--text-primary)]">Brain connector</strong> (a remote
              MCP server that lets the AI apps you connect, such as Claude and ChatGPT, recall and write
              your memories) are entirely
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
                the archive of forgotten memories. We do <strong>not</strong> collect your conversations with an AI app,
                chat history, prompts, or other files. The{" "}
                <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">brain_memorize</code>{" "}
                tool stores only the specific content you ask to remember — never the whole
                conversation.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Two-factor sign-in, if you turn it on.</strong>{" "}
                We record that it is on and since when, a keyed hash of each recovery code, and,
                for the 30 minutes it is valid, a hash of an open recovery link. We cannot read a
                recovery code back. The secret that your authenticator app uses is kept by
                Firebase Authentication as part of sign-in, not in our database. We do not ask for
                a phone number. All of this is deleted when you turn two-factor sign-in off or
                delete your account. The{" "}
                <a href="/docs/advanced/two-factor-sign-in" className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2">
                  two-factor sign-in page
                </a>{" "}
                explains how it works.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Daily summary figures.</strong> Each
                time a brain syncs, the server reads it and keeps one summary row per brain per
                day: the number of memories, a health score and its parts, how many memories are
                strong, fading or dormant, how many links and clusters there are, the counts by
                memory kind, the names and levels of the topic areas the brain knows most about,
                and when the brain last ran its sleep cycle and how many phases ran. These rows
                hold no memory text. They are kept in our database, outside the encrypted brain
                archive, and are deleted when you delete the brain or your account. They draw the
                charts in your Brain Cloud panel. We also look at them across accounts, for
                example to see how often sleep is run, when we decide what to build.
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
                devices, and revoke the connector&apos;s access in the AI app you connected, at any
                time.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">The AI apps you connect.</strong> When
                an AI app you connected asks for a memory, the connector sends that memory to the
                app, at your request. From there the provider of that app handles it under its own
                terms and privacy policy, which may allow the provider to use it to improve its
                product. This applies to apps such as Anthropic&apos;s Claude, OpenAI&apos;s ChatGPT
                and Meta&apos;s Muse. We send a memory only to an app you connected yourself, and
                nothing more once you disconnect it.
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
              backed up within the EU. Requests from the AI apps you connect reach that server
              through Cloudflare&apos;s network, as described below. We rely on a small set of
              sub-processors, solely to operate the Service:
            </p>
            <ul className="list-disc pl-5 space-y-1.5 mt-3">
              <li>
                <strong className="text-[var(--text-primary)]">Contabo</strong> (Germany, EU) —
                server hosting for Brain Cloud and the connector.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Cloudflare</strong> — serves this
                website, carries requests to the connector (mcp.brainmemory.ai) to our server in
                Germany, and holds encrypted off-site backups (Cloudflare R2, EU-jurisdiction
                bucket). A connector request and its answer, which can contain the text of your
                memories, are decrypted in Cloudflare&apos;s memory on the way, at the Cloudflare
                location nearest the AI app that sent the request. That location can be outside the
                EU, most often in the United States. Cloudflare passes them on and does not keep
                their content. Backups contain only ciphertext.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Google Cloud KMS</strong> (EU) —
                manages the keys that encrypt your brains at rest; key material never leaves KMS.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Google Firebase Authentication</strong>{" "}
                — sign-in (your account identity only: your Google account, or your email address
                and password, and the authenticator secret if you turn on two-factor sign-in).
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Scaleway</strong> (France, EU) — delivers
                the emails that confirm your address or reset your password, the notices about
                two-factor sign-in, the getting-started email to new accounts, and the emails about
                shared brains. It receives the email
                address and the message.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Stripe</strong> — payment processing
                for paid subscriptions. We never see or store your full card details.
              </li>
            </ul>
            <p className="mt-3">
              Firebase, Stripe and Cloudflare are global providers that may process limited data
              (your account identity; billing details; connector requests while they are carried)
              outside the EU. Where that happens, those transfers rely on
              the providers&apos; standard safeguards, such as the EU Standard Contractual Clauses and
              applicable adequacy decisions. We use no third-party advertising or analytics processors.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">Emails we send</h2>
            <p>
              Account emails, such as the links that confirm your address or reset your
              password and the notices that two-factor sign-in was turned on, turned off or
              used for a recovery, are part of the Service.
              When you create a Brain Cloud account, we also send{" "}
              <strong className="text-[var(--text-primary)]">one getting-started email</strong> that
              explains how to use it. Its version depends on the first AI tool you connect, or explains
              how to connect one. We send it on the basis of our legitimate interest in helping new
              users begin. You can object at any time, for example with the unsubscribe link in the
              email. The email contains no tracking pixels or tracked links. In December 2026 we also
              sent one such email to accounts that already existed.
            </p>
            <p className="mt-3">
              For this we record which tool you connected first, and whether and when the email was
              sent. These records are deleted with your account. If you unsubscribe, or the email
              cannot be delivered, we keep a keyed hash of your address, not the address itself, so
              that we do not write to it again, also after the account is deleted.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Shared brains.</strong> The first time you
              create a shared brain, we send you one email that explains how it works. When the owner of a
              shared brain invites an email address, we send one invitation to that address. It names the
              owner, their email address and the shared brain, and carries a link that works for 7 days.
              The address may belong to someone who has no account: we use it only for that invitation and
              delete it when the invitation is accepted, declined, cancelled or expired. When an
              invitation is accepted or declined, we tell the owner by email, with the name and address of
              the person who answered. We send these emails on the basis of our legitimate interest, and
              the owner&apos;s, in making an invitation reach the person it is meant for. Each one has a
              link that stops all such emails to that address. They contain no tracking pixels or tracked
              links.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">The size of your brain.</strong> On the Free
              plan we send you an email when your brain is close to the limit of the plan, and when it has
              reached it, at most once a month. Only the first email that it is full can follow sooner.
              For this we record the size of your brain, how many memories it holds, and whether and when
              each email was last sent. These records are deleted with your account.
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
              The films on the home page are hosted on YouTube. The page makes no request to YouTube
              until you press play; the player then loads from YouTube&apos;s privacy-enhanced domain
              (youtube-nocookie.com), and YouTube&apos;s own privacy policy applies to it. No Brain
              Memory data goes to YouTube.
            </p>
            <p className="mt-3">
              The Brain Cloud dashboard uses only{" "}
              <strong className="text-[var(--text-primary)]">strictly necessary</strong> browser
              storage to work — your sign-in session (via Firebase) and your theme preference. None of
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
            <p className="mt-3">
              When you delete your account, the dashboard asks why you are leaving. Answering is
              optional and changes nothing about the deletion. We keep an answer for one year, with
              the day it was given and without your name, email address or account number.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">Shared brains</h2>
            <p>
              A shared brain is a separate place where the members of a team keep short entries they chose
              to share. It is off until you create or join one. From then on, the AI tools you connected
              can search it, and suggest an entry only when you ask, unless you choose otherwise on the
              Team page. You can switch this off there at any time. Nothing from your personal brain is
              ever placed in a shared brain automatically.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">What we store.</strong> For each shared
              brain: its name, its members and their roles, invitations (the email address the owner
              entered, until the invitation is used or expires after 7 days), and the entries. For each
              entry: its title and text, who shared it and when, and whether it was later replaced or
              retired. We also keep a record of who did what and when (for example &quot;retired an
              entry&quot;). That record never contains the text of an entry or what anyone searched for.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Suggestions.</strong> An AI tool you
              connected can suggest an entry. A suggestion is visible only to you. Nobody else, including
              the owner of the shared brain, can see it or learn that it exists. It becomes an entry only
              when you approve it yourself on the Team page, or as described in the next paragraph if you
              chose that. It is deleted after 14 days if you do not approve it. The AI tool can add whether it
              would share the suggestion, and why. Only you see that, and it is deleted with the suggestion.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Sharing without review.</strong> This is off
              unless the owner of a shared brain allows it and you also switch it on for yourself, on the
              page of that shared brain. While it is on, entries your AI tools suggest there can be
              shared with every member at once, under your name and marked as not reviewed, without you
              reading them first. You can switch it off at any time and erase entries that were shared
              this way. We record when it was switched on or off, and by whom.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Trusted sources.</strong> The owner of a
              shared brain can let a program of their choice add entries to it, under a name the owner
              gives it and marked as coming from an automatic source. Nobody reads these entries first,
              except those that read like instructions, which wait for the owner for up to 14 days. We
              store the name of the source, a hash of its key, when it was last used, and its entries.
              The owner can stop a source at any time and erase everything it added.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Who can read an entry.</strong> Every member
              of that shared brain, with your name and the date. When you approve an entry, the page first shows you
              the exact text and the names of everyone who will be able to read it. Members read entries
              through the Team page and through the AI tools they connected. Once a member&apos;s AI tool
              has shown them an entry, a copy may remain in that conversation, which we do not control.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Encryption.</strong> Entries and suggestions
              are encrypted at rest, with a key per shared brain for entries and your own key for
              suggestions. As with personal brains, this is server-side encryption with keys we manage. It
              is not end-to-end encryption.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Searching.</strong> When a member&apos;s AI
              tool searches a shared brain, our connector loads that brain&apos;s current entries into
              memory, ranks them and returns the best matches. It does not write them to disk and drops
              them after 15 minutes without use. Searches are not stored, and one member&apos;s searches
              do not change what another member sees.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">When you leave or are removed.</strong> You
              lose access at once. Your suggestions that were not yet approved are deleted. Entries you
              shared stay in the shared brain with your name, because your team relies on them. You can
              retire your own entries before you leave.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">When you delete your account.</strong> Your
              memberships and unapproved suggestions are deleted. Entries you shared stay, shown as
              written by &quot;Former member&quot;. If you owned a shared brain, it becomes read-only and
              is deleted after 30 days unless a contributor takes it over.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Entries you wrote, after you have
              gone.</strong> We keep them because the other members rely on them (our and their legitimate
              interest). You can object: write to us from the address of your account, before or after you
              leave, and we will erase the entries you shared.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Removing an entry for good.</strong> Retiring
              an entry takes it out of search but keeps it in the shared brain&apos;s history. The owner
              of a shared brain can erase an entry permanently, and you can erase entries that were shared
              for you without review. If an entry contains personal data about
              you and the owner does not act, write to us (see Contact) and we will erase it. An erased
              entry can remain in our encrypted backups for up to 30 days.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Closing a shared brain.</strong> The owner
              can close it. It is then read-only for 30 days, during which members can export it, and is
              deleted after that.
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Other people in an entry.</strong> Do not put
              customer data, passwords or sensitive personal information in an entry; the Team page asks
              you to confirm this each time you approve one. With sharing without review, nobody checks this
              first, and you remain responsible for it. If you share something about another person, you are
              responsible for being allowed to.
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
              Requests from public authorities
            </h2>
            <p>
              If a court, the police or another public authority asks us for a user&apos;s data, we
              follow these rules:
            </p>
            <ul className="list-disc pl-5 space-y-1.5 mt-3">
              <li>
                <strong className="text-[var(--text-primary)]">We check that the request is lawful.</strong>{" "}
                We act only on a written request that names its legal basis and comes from an
                authority with the power to make it under Dutch or EU law.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">We refuse or contest a request that is not.</strong>{" "}
                A request without a valid legal basis, or one that asks for more than its basis
                allows, is refused or challenged.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">We hand over the minimum.</strong> We
                disclose only the data the request requires, for the named account only.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">We keep a record.</strong> For each
                request we record who asked, what was asked, the legal basis, what we answered and
                why.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">We tell you.</strong> We tell the
                person concerned about a request for their data, unless the law forbids it.
              </li>
            </ul>
            <p className="mt-3">
              We have not received a request of this kind so far.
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
