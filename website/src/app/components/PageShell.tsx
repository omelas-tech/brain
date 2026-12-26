import Link from "next/link";

const LEGAL = [
  { href: "/privacy", label: "Privacy", key: "privacy" },
  { href: "/terms", label: "Terms", key: "terms" },
  { href: "/security", label: "Security", key: "security" },
];

/**
 * Shell for the text pages (privacy, terms, security, support): a large title
 * with a mono meta line where the page has one, then the body. Legal pages get a side nav between
 * the three documents.
 */
export default function PageShell({
  title,
  meta,
  current,
  children,
}: {
  title: string;
  meta?: string;
  current?: "privacy" | "terms" | "security";
  children: React.ReactNode;
}) {
  return (
    <main className="wrap text-page">
      <div className="page-head">
        {meta && <span className="label">{meta}</span>}
        <h1>{title}</h1>
      </div>
      <div className="legal">
        {current && (
          <nav className="legal-nav" aria-label="Legal documents">
            {LEGAL.map((l) => (
              <Link key={l.key} href={l.href} aria-current={l.key === current ? "page" : undefined}>
                {l.label}
              </Link>
            ))}
          </nav>
        )}
        <div className="legal-body text-body">{children}</div>
      </div>
    </main>
  );
}
