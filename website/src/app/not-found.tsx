import type { Metadata } from "next";
import Link from "next/link";
import Header from "./components/Header";
import Footer from "./components/Footer";
import Glyph from "./components/Glyph";

export const metadata: Metadata = {
  title: "Page not found — Brain Memory",
  robots: { index: false },
};

export default function NotFound() {
  return (
    <div className="min-h-dvh flex flex-col">
      <Header />
      <main className="wrap nf flex-1">
        <Glyph className="glyph" title={null} />
        <span className="label">404</span>
        <h1>This page has been forgotten.</h1>
        <p>It may have moved, or it never existed. The docs and the blog are still here.</p>
        <div className="actions">
          <Link className="btn btn-ink" href="/">Home</Link>
          <Link className="btn btn-line" href="/docs">Docs</Link>
          <Link className="btn btn-line" href="/blog">Blog</Link>
        </div>
      </main>
      <Footer />
    </div>
  );
}
