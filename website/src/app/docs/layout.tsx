import type { Metadata } from "next";
import Header from "@/app/components/Header";
import Footer from "@/app/components/Footer";
import DocsNav from "@/app/components/docs/DocsNav";
import DocsMobileNav from "@/app/components/docs/DocsMobileNav";
import TableOfContents from "@/app/components/docs/TableOfContents";
import DocStructuredData from "@/app/components/docs/DocStructuredData";

export const metadata: Metadata = {
  title: "Documentation — Brain Memory",
  description:
    "How to install, use and tune Brain Memory, long-term memory for AI agents.",
};

export default function DocsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-dvh">
      <DocStructuredData />
      <Header />

      {/* Body */}
      <div className="mx-auto flex max-w-[1240px] px-5 sm:px-8">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:block w-60 shrink-0">
          <div className="sticky top-16 h-[calc(100vh-4rem)] overflow-y-auto py-8 pr-6">
            <DocsNav />
          </div>
        </aside>

        {/* Main Content */}
        <main className="min-w-0 flex-1 px-2 py-10 lg:px-10">
          <DocsMobileNav />
          <article className="prose-doc max-w-3xl">
            {children}
          </article>
        </main>

        {/* Table of Contents */}
        <TableOfContents />
      </div>
      <Footer />
    </div>
  );
}
