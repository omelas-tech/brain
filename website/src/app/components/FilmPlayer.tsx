"use client";

import { useState } from "react";

/**
 * "Brain Memory in a minute", on the Omelas YouTube channel. `youtubeId` is the
 * part after `?v=` in the watch URL. The poster is a frame of the film, served
 * from this site.
 */
export const FILM = {
  youtubeId: "OsQjcebdvSc",
  poster: "/film/brain-memory-in-a-minute.jpg",
  title: "Brain Memory in a minute",
  description:
    "What Brain Memory does: memories as plain Markdown files, recall that fades and strengthens like human memory, and one brain shared by every agent you use.",
  duration: "PT1M4S",
  length: "1:04",
  uploadDate: "2026-12-03",
} as const;

/** "Shared brains: team memory for AI tools", on the same channel. */
export const SHARED_BRAINS_FILM = {
  youtubeId: "wHdW6QISd8Q",
  poster: "/film/shared-brains.jpg",
  title: "Shared brains: team memory for AI tools",
  description:
    "How a team sets up a shared brain in Brain Cloud and uses it: an AI tool suggests an entry, a person approves it, and every teammate's AI tools can find it.",
  duration: "PT54S",
  length: "0:54",
  uploadDate: "2026-12-20",
} as const;

/** "Brain Memory reminders: say 'remind me' to your AI coding agent", on the same channel. */
export const REMINDERS_FILM = {
  youtubeId: "i2neeBXJx6M",
  poster: "/film/reminders.jpg",
  title: "Reminders in your coding agent",
  description:
    "Ask your coding agent to remind you on a day. It shows the reminder when you start a session, from that day on, until you say it is done.",
  duration: "PT37S",
  length: "0:37",
  uploadDate: "2026-12-25",
} as const;

type Film = typeof FILM | typeof SHARED_BRAINS_FILM | typeof REMINDERS_FILM;

/**
 * Click-to-load: the youtube-nocookie iframe exists only after the visitor
 * presses play, so the page makes no request to YouTube on load (privacy
 * policy, "Cookies & browser storage"). `startPlaying` is for a player that a
 * press on a play button elsewhere on the page puts there; never set it on load.
 */
export default function FilmPlayer({
  film = FILM,
  eager = false,
  startPlaying = false,
  onPlay,
}: {
  film?: Film;
  eager?: boolean;
  startPlaying?: boolean;
  onPlay?: () => void;
}) {
  const [playing, setPlaying] = useState(startPlaying);
  return (
    <div className="film-frame">
      {playing ? (
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${film.youtubeId}?autoplay=1&rel=0&modestbranding=1&cc_load_policy=0`}
          title={film.title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
        />
      ) : (
        <button type="button" onClick={() => { setPlaying(true); onPlay?.(); }} aria-label={`Play: ${film.title} (${film.length})`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={film.poster} alt={`Video: ${film.title}`} loading={eager ? "eager" : "lazy"} fetchPriority={eager ? "high" : "auto"} width={1280} height={720} />
          <span className="film-play">
            <span className="disc">
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 4.5v15l13-7.5z" fill="currentColor" />
              </svg>
            </span>
            Watch · {film.length}
          </span>
        </button>
      )}
    </div>
  );
}
