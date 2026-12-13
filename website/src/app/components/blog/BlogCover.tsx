"use client";

import { usePathname } from "next/navigation";
import { getBlogCover } from "@/lib/blog";

/** The current post's cover. Renders nothing for a post without one. */
export default function BlogCover() {
  const cover = getBlogCover(usePathname().replace(/\/$/, ""));
  if (!cover) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={cover.src}
      alt={cover.alt}
      width={1200}
      height={630}
      style={{ width: "100%", height: "auto", borderRadius: 8, margin: "20px 0 32px" }}
    />
  );
}
