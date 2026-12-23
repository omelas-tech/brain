import Header from "../components/Header";
import Footer from "../components/Footer";
import PageShell from "../components/PageShell";

export const metadata = {
  title: "Terms of Service — Brain Memory",
  description:
    "Terms of Service for Brain Memory — the plugin, the optional Brain Cloud sync hub, and the Brain connector, operated by Omelas.",
  alternates: { canonical: "/terms" },
};

function code(text: string) {
  return (
    <code className="font-mono text-xs bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 rounded">
      {text}
    </code>
  );
}

export default function TermsPage() {
  return (
    <div className="min-h-dvh">
      <Header />

      <PageShell title="Terms of Service" meta="last updated · december 2026" current="terms">

        <div className="space-y-8 text-[var(--text-secondary)] leading-relaxed text-[0.9375rem]">
          <section>
            <p>
              These Terms of Service (&ldquo;Terms&rdquo;) govern your use of Brain Memory — the{" "}
              {code("brain-memory")} plugin and CLI, the optional hosted{" "}
              <strong className="text-[var(--text-primary)]">Brain Cloud</strong> sync service, and
              the <strong className="text-[var(--text-primary)]">Brain connector</strong>{" "}
              (collectively, the &ldquo;Service&rdquo;), operated by{" "}
              <strong className="text-[var(--text-primary)]">Omelas</strong> (
              <a
                href="https://omelas.tech"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                omelas.tech
              </a>
              ), a sole proprietorship (eenmanszaak) registered in the Netherlands
              (KvK&nbsp;98455303, VAT&nbsp;NL005331814B35) (&ldquo;we&rdquo;, &ldquo;us&rdquo;). By
              installing, accessing, or using the Service you agree to these Terms. If you do not
              agree, do not use the Service.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">1. The Service</h2>
            <p>
              Brain Memory is a local-first memory system for AI coding agents. The plugin stores
              your memories as plain files on your own device. Brain Cloud and the Brain connector
              are <strong>optional</strong> hosted components that sync your memories and expose them
              to compatible AI clients. We may add, change, or discontinue features over time. The
              Service integrates with third-party products (such as Anthropic&apos;s Claude,
              OpenAI&apos;s ChatGPT and Google sign-in) whose own terms govern your use of them; we are not responsible for
              third-party services.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              2. Accounts &amp; eligibility
            </h2>
            <p>
              The local plugin requires no account. Brain Cloud and the connector require signing in
              via Firebase authentication, with a Google account or with an email address and
              password. You are responsible for safeguarding
              your account and for all activity under it, and you must provide accurate information.
              You must be at least 13 years old (or the minimum age of digital consent in your
              jurisdiction) and legally able to enter into these Terms. A personal brain belongs to
              one signed-in account; you are responsible for using the correct account. A shared brain
              (section 5) is used by the accounts its owner invited.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">3. Acceptable use</h2>
            <p>You agree not to:</p>
            <ul className="list-disc pl-5 space-y-1.5 mt-2">
              <li>use the Service to violate any law or infringe anyone&apos;s rights;</li>
              <li>
                upload content you have no right to store, or content that is unlawful, malicious, or
                harmful;
              </li>
              <li>
                attempt to access another user&apos;s brain or account, probe or breach security, or
                circumvent rate limits, quotas, or access controls;
              </li>
              <li>
                disrupt or overload the Service, or use it to build a competing service by bulk
                extraction; or
              </li>
              <li>reverse engineer the hosted components except to the extent the law permits.</li>
            </ul>
            <p className="mt-3">
              We may suspend or limit access to protect the Service or other users, with notice where
              practicable.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              4. Your content &amp; data
            </h2>
            <p>
              <strong className="text-[var(--text-primary)]">You own your memories.</strong> We claim
              no ownership of the content you create or sync. You grant us a limited license to store,
              process, transmit, and display your content solely to operate and provide the Service to
              you (for example, to run server-side recall and sync your brain across your devices). We
              do not sell your content and do not use it to train models. When you connect an AI app
              to the Brain connector, you instruct us to send that app the memories it asks for; its
              provider then handles them under its own terms and privacy policy, which may allow the
              provider to use them to improve its product. How we handle your data —
              including encryption at rest, RAM-only working copies on the connector, and our
              retention, export, and deletion practices — is described in our{" "}
              <a
                href="/privacy"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                Privacy Policy
              </a>
              , which is incorporated into these Terms. You are responsible for keeping your own
              backups; the {code("/brain:sync export")} command produces a portable, optionally
              encrypted copy at any time.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">5. Shared brains</h2>
            <p>
              A shared brain is an optional part of Brain Cloud in which several accounts keep
              entries they chose to share. It is separate from your personal brain.
            </p>
            <ul className="list-disc pl-5 space-y-1.5 mt-2">
              <li>
                <strong className="text-[var(--text-primary)]">What you share.</strong> An entry
                reaches a shared brain only when you approve it, or, if you switched on sharing
                without review for that shared brain, when an AI tool you connected suggests it.
                Those entries count as shared by you. If you own a shared brain and let a program
                add entries to it as a trusted source, what it adds counts as shared by you too.
                An entry is shown to every
                member of that shared brain, with your name, in the dashboard and through the AI
                tools they connected. You keep ownership of it. The license in section 4 also
                covers this: we may store the entry and show it to the members of that shared
                brain, including after you leave it or delete your account, until the entry is
                erased or the shared brain is deleted. The Privacy Policy describes how to have
                entries you shared erased.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Your responsibility.</strong>
                Share only what you have the right to share. Do not put customer data, passwords
                or sensitive personal information in an entry.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Other members.</strong> We do not
                review what members share. Each member is responsible for their own entries and
                for what they do with entries they read. Text that a member&apos;s AI tool has
                read can remain in that member&apos;s conversations, which we do not control.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">The owner.</strong> Whoever
                creates a shared brain is its owner. The owner decides who is a member and in
                which role, and can remove members, erase entries, offer ownership to another
                member, and close the shared brain. A closed shared brain is read-only for 30
                days and is then deleted. If the owner deletes their account, the shared brain
                becomes read-only and is deleted after 30 days unless a contributor takes it
                over.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Invitations.</strong> When you
                invite an email address, we send an invitation to it that shows your name and
                email address. Invite only people who can expect it, such as your teammates, and
                do not use invitations to send unwanted messages.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Limits.</strong> How many
                members and entries a shared brain can have, and how many shared brains you can own,
                depends on the owner&apos;s plan. We may change these limits; a change does not remove
                members or entries that are already there.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              6. Subscriptions &amp; billing
            </h2>
            <p>
              The plugin and local use are free and open source. Brain Cloud may offer free and paid
              subscription tiers. Paid plans are billed in advance through our payment processor,
              Stripe, on a recurring basis (monthly or annual) until cancelled.
            </p>
            <ul className="list-disc pl-5 space-y-1.5 mt-2">
              <li>
                <strong className="text-[var(--text-primary)]">Renewal.</strong> Subscriptions renew
                automatically at the then-current price unless you cancel before the renewal date.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Cancellation.</strong> You may cancel
                anytime from the dashboard; access continues through the end of the paid period and
                does not renew thereafter.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Refunds.</strong> Except where required
                by law, payments are non-refundable, and partial periods are not pro-rated.
              </li>
              <li>
                <strong className="text-[var(--text-primary)]">Price &amp; tax changes.</strong> We may
                change prices with notice; changes apply on your next renewal. You are responsible for
                applicable taxes.
              </li>
            </ul>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">VAT.</strong> Unless marked otherwise,
              prices are stated exclusive of VAT; we add VAT at the rate applicable to your country
              where required (EU One-Stop-Shop).
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Right of withdrawal (EU/EEA consumers).</strong>{" "}
              You normally have 14 days to withdraw from a purchase of digital services. Because Brain
              Cloud is supplied to you immediately, by subscribing and requesting immediate access you
              expressly consent to immediate performance and acknowledge that you{" "}
              <strong className="text-[var(--text-primary)]">lose your 14-day right of withdrawal</strong>{" "}
              once the service has been fully performed. This does not affect your other mandatory
              statutory consumer rights.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              7. Intellectual property
            </h2>
            <p>
              The Brain Memory and Omelas names, logos, and brand are ours. The {code("brain-memory")}{" "}
              software is provided under its open-source license (see the public repository); these
              Terms govern the hosted Service, not your rights under that license. Aside from the
              rights expressly granted, we reserve all rights in the Service.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              8. Availability &amp; disclaimers
            </h2>
            <p>
              The hosted Service is provided <strong>&ldquo;as is&rdquo;</strong> and{" "}
              <strong>&ldquo;as available&rdquo;</strong>, without warranties of any kind, whether
              express or implied, including merchantability, fitness for a particular purpose, and
              non-infringement. We do not warrant that the Service will be uninterrupted, error-free,
              or that data will never be lost. Because Brain Memory is local-first, keeping a local or
              exported copy of your brain is the recommended safeguard against any cloud outage or data
              loss.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              9. Limitation of liability
            </h2>
            <p>
              To the maximum extent permitted by law, Omelas will not be liable for any indirect,
              incidental, special, consequential, or punitive damages, or for any loss of data,
              profits, or goodwill. Our total liability for any claim relating to the Service is
              limited to the greater of the amount you paid us for the Service in the twelve months
              before the claim, or USD&nbsp;50. Some jurisdictions do not allow certain limitations, so
              parts of this section may not apply to you.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">10. Indemnification</h2>
            <p>
              You agree to indemnify and hold Omelas harmless from claims, damages, and expenses
              (including reasonable legal fees) arising out of your content, your use of the Service,
              or your violation of these Terms or applicable law.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">11. Termination</h2>
            <p>
              You may stop using the Service at any time and delete your account and synced brain from
              the dashboard. What then happens to entries you shared in a shared brain, and to a shared
              brain you own, is set out in section 5. We may suspend or terminate access if you materially breach these Terms or
              to comply with the law. On termination, your right to use the hosted Service ends; you can
              export your brain beforehand, and your local files remain yours and untouched. Sections
              that by their nature should survive termination (ownership, disclaimers, liability limits,
              indemnification, and governing law) survive.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">12. Changes to these Terms</h2>
            <p>
              We may update these Terms from time to time. When we make material changes, we will
              update the &ldquo;last updated&rdquo; date above and, where appropriate, provide
              additional notice. Your continued use of the Service after changes take effect constitutes
              acceptance of the revised Terms.
            </p>
          </section>

          <section>
            <h2 className="font-semibold text-[var(--text-primary)] mb-2">
              13. Governing law &amp; contact
            </h2>
            <p>
              These Terms are governed by the laws of{" "}
              <span className="text-[var(--text-primary)]">the Netherlands</span>, without regard to
              its conflict-of-laws rules, and you agree to the exclusive jurisdiction of the competent
              courts of the Netherlands, except where mandatory consumer-protection law (including
              applicable EU consumer rules) provides otherwise. Questions about these Terms? Contact
              us at{" "}
              <a
                href="mailto:support@omelas.tech"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                support@omelas.tech
              </a>
              .
            </p>
            <p className="mt-3">
              <strong className="text-[var(--text-primary)]">Operator &amp; legal information:</strong>{" "}
              Omelas (
              <a
                href="https://omelas.tech"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                omelas.tech
              </a>
              ), a sole proprietorship (eenmanszaak) established in the Netherlands ·
              Petrus&nbsp;Dondersstraat&nbsp;80, 5614&nbsp;AJ&nbsp;Eindhoven · KvK&nbsp;98455303
              · VAT&nbsp;NL005331814B35 ·{" "}
              <a
                href="mailto:support@omelas.tech"
                className="text-[var(--accent-text)] hover:text-[var(--accent-hover)] underline underline-offset-2"
              >
                support@omelas.tech
              </a>
              .
            </p>
          </section>
        </div>
      </PageShell>

      <Footer />
    </div>
  );
}
