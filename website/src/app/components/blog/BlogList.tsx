"use client";

import Link from "next/link";
import { useState } from "react";

export type BlogListItem = {
  href: string;
  title: string;
  description: string;
  tag: string;
  date: string;
  dateLabel: string;
  readingTime: string;
};

/** Blog index: latest post featured, the rest as a hairline list, with topic pills. */
export default function BlogList({ posts }: { posts: BlogListItem[] }) {
  const tags = Array.from(new Set(posts.map((p) => p.tag)));
  const [tag, setTag] = useState<string | null>(null);
  const shown = tag ? posts.filter((p) => p.tag === tag) : posts;
  const [first, ...rest] = shown;

  return (
    <>
      <div className="blog-head">
        <div className="page-head" style={{ paddingBlock: 0 }}>
          <h1>Blog</h1>
          <p>How Brain Memory works, what the benchmarks found, including the results that went against it.</p>
        </div>
        <div role="group" aria-label="Filter by topic" className="pills">
          <button type="button" aria-pressed={tag === null} onClick={() => setTag(null)}>All</button>
          {tags.map((t) => (
            <button key={t} type="button" aria-pressed={tag === t} onClick={() => setTag(t)}>{t}</button>
          ))}
        </div>
      </div>

      {first && (
        <Link href={first.href} className="post-row featured">
          <div className="meta">
            <span>{tag ? first.dateLabel : `latest · ${first.dateLabel}`}</span>
            <span>{first.tag.toLowerCase()} · {first.readingTime}</span>
          </div>
          <div className="body">
            <h2>{first.title}</h2>
            <p>{first.description}</p>
            <span className="link-arrow">Read the post →</span>
          </div>
        </Link>
      )}

      <ol className="post-list">
        {rest.map((p) => (
          <li key={p.href}>
            <Link href={p.href} className="post-row">
              <div className="meta">
                <time dateTime={p.date}>{p.dateLabel}</time>
                <span>{p.tag.toLowerCase()} · {p.readingTime}</span>
              </div>
              <div className="body">
                <h3>{p.title}</h3>
                <p>{p.description}</p>
              </div>
            </Link>
          </li>
        ))}
      </ol>
    </>
  );
}
