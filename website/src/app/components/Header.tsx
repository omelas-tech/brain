"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import Glyph from "./Glyph";
import SearchDialog from "./docs/SearchDialog";

const LINKS = [
  { href: "/docs", label: "Docs", match: (p: string) => p.startsWith("/docs") && !p.startsWith("/docs/benchmarks") },
  { href: "/docs/benchmarks", label: "Benchmarks", match: (p: string) => p.startsWith("/docs/benchmarks") },
  { href: "/blog", label: "Blog", match: (p: string) => p.startsWith("/blog") },
  { href: "https://app.brainmemory.ai/login", label: "Brain Cloud", match: () => false },
];

export default function Header() {
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  const onDocs = pathname.startsWith("/docs");

  useEffect(() => setOpen(false), [pathname]);

  const links = LINKS.map((l) =>
    l.href.startsWith("http") ? (
      <a key={l.href} href={l.href}>{l.label}</a>
    ) : (
      <Link key={l.href} href={l.href} aria-current={l.match(pathname) ? "page" : undefined}>
        {l.label}
      </Link>
    ),
  );

  return (
    <header className="nav" id="nav">
      <nav className="nav-inner" aria-label="Main">
        <Link className="brand" href="/" aria-label="Brain Memory home">
          <Glyph className="glyph" title={null} />
          Brain Memory
        </Link>

        <div className="nav-links">{links}</div>

        <div className="nav-right">
          {onDocs && <SearchDialog />}
          <a className="plain" href="https://github.com/omelas-tech/brain" target="_blank" rel="noopener noreferrer">GitHub</a>
          <a className="btn btn-ink btn-sm hide-sm" href="https://app.brainmemory.ai/login">Sign in</a>
          <button
            type="button"
            className="nav-burger"
            aria-label="Menu"
            aria-expanded={open}
            aria-controls="nav-menu"
            onClick={() => setOpen((v) => !v)}
          >
            <span /><span /><span />
          </button>
        </div>
      </nav>

      {open && (
        <div className="nav-menu" id="nav-menu">
          {links}
          <a href="https://github.com/omelas-tech/brain" target="_blank" rel="noopener noreferrer">GitHub</a>
          <a href="https://www.npmjs.com/package/brain-memory" target="_blank" rel="noopener noreferrer">npm</a>
          <a href="https://app.brainmemory.ai/login">Sign in</a>
        </div>
      )}
    </header>
  );
}
