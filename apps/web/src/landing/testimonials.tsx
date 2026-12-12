import NewTwitterIcon from "@hugeicons/core-free-icons/NewTwitterIcon";
import PauseIcon from "@hugeicons/core-free-icons/PauseIcon";
import PlayIcon from "@hugeicons/core-free-icons/PlayIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";
import goyalAvatar from "../assets/testimonials/alana-goyal.jpg";
import banesAvatar from "../assets/testimonials/chris-banes.jpg";
import ishanAvatar from "../assets/testimonials/ishan.jpg";
import lutkeAvatar from "../assets/testimonials/tobi-lutke.jpg";
import haisfieldAvatar from "../assets/testimonials/rob-haisfield.jpg";
import sunartoAvatar from "../assets/testimonials/scott-sunarto.jpg";
import swairAvatar from "../assets/testimonials/swair.jpg";
import tossellAvatar from "../assets/testimonials/ben-tossell.jpg";
import { trackLandingEvent } from "./analytics";
import { ChevronLeft, ChevronRight } from "./app-mock-parts";
import { useActiveWhileVisible, useReducedMotion } from "./visibility";

export type TestimonialSource = "x" | "github" | "blog";

const TESTIMONIALS = [
  {
    author: "ishan",
    byline: "@0xishand",
    avatar: ishanAvatar,
    source: "x",
    url: "https://x.com/0xishand/status/2098304763368767697",
    quote:
      "bb is one of the most impressive tools I've used in a very long time. With a few prompts you can completely generate your own in-IDE tooling for anything. This is exactly how adaptive UIs should act and feel.",
  },
  {
    author: "Tobi Lütke",
    byline: "@tobi",
    avatar: lutkeAvatar,
    source: "x",
    url: "https://x.com/tobi/status/2111930824035836020",
    quote: "bb is really great",
  },
  {
    author: "Chris Banes",
    byline: "@chrisbanes",
    avatar: banesAvatar,
    source: "x",
    url: "https://x.com/chrisbanes/status/2095501731530481784",
    quote:
      "After trying out bb for a few days, I might have just replaced the ChatGPT app.\n\nThe ability to extend it with easy-to-create plugins is just :chef_kiss:",
  },
  {
    author: "Ben Tossell",
    byline: "@bentossell",
    avatar: tossellAvatar,
    source: "x",
    url: "https://x.com/bentossell/status/2085300851824787550",
    quote: "best new app i’ve tried in a while\n\nlikely my new default",
  },
  {
    author: "Rob Haisfield",
    byline: "@RobertHaisfield",
    avatar: haisfieldAvatar,
    source: "x",
    url: "https://x.com/RobertHaisfield/status/2118133290460995727",
    quote:
      "literally anyone who works heavily with agents can trivially customize it to their needs and workflows",
  },
  {
    author: "Alana Goyal",
    byline: "@alanaagoyal",
    avatar: goyalAvatar,
    source: "x",
    url: "https://x.com/alanaagoyal/status/2085121395361828929",
    quote:
      "truly one of the craziest pieces of software i've used in the past six months",
  },
  {
    author: "Swair",
    byline: "@swairshah",
    avatar: swairAvatar,
    source: "x",
    url: "https://x.com/swairshah/status/2095643295020122216",
    quote:
      "Only good malleable software I've used in the LLM era is bb… So good I could get the codex voice integration to be much more powerful in bb than in codex.",
  },
  {
    author: "Scott Sunarto",
    byline: "@smsunarto",
    avatar: sunartoAvatar,
    source: "x",
    url: "https://x.com/smsunarto/status/2087277136952578498",
    quote:
      "i’ve been using bb for the past week, and I have to say that no AI dev tool have stick with me and became my daily driver as quickly as bb",
  },
] as const;

const count = TESTIMONIALS.length;

export function Testimonials() {
  const { ref, active } = useActiveWhileVisible<HTMLElement>();
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reading, setReading] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const playing = !paused && !reduced;
  useEffect(() => {
    if (!playing || !active || reading) return;
    const timer = window.setInterval(
      () => setIndex((i) => (i + 1) % count),
      8000,
    );
    return () => window.clearInterval(timer);
  }, [playing, active, reading]);

  function move(step: number) {
    setPaused(true);
    setIndex((i) => (i + step + count) % count);
  }

  return (
    <section
      ref={ref}
      id="testimonials"
      className="home-quotes"
      aria-label="What builders say about bb"
      aria-roledescription="carousel"
      data-section="testimonials"
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") move(1);
        if (e.key === "ArrowLeft") move(-1);
      }}
    >
      <div
        className="tm-quotes"
        onMouseEnter={() => setReading(true)}
        onMouseLeave={() => setReading(false)}
        aria-live={playing ? "off" : "polite"}
        onTouchStart={(e) => {
          const point = e.touches[0];
          touch.current = point ? { x: point.clientX, y: point.clientY } : null;
        }}
        onTouchEnd={(e) => {
          const start = touch.current;
          touch.current = null;
          const end = e.changedTouches[0];
          if (!start || !end) return;
          const dx = end.clientX - start.x;
          if (
            Math.abs(dx) > 48 &&
            Math.abs(dx) > Math.abs(end.clientY - start.y)
          )
            move(dx < 0 ? 1 : -1);
        }}
      >
        {TESTIMONIALS.map((t, i) => (
          <figure key={t.url} inert={index !== i} aria-hidden={index !== i}>
            <blockquote>“{t.quote}”</blockquote>
            <figcaption>
              <a
                className="tm-author"
                href={t.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${t.author}: read the post`}
                onFocus={() => setPaused(true)}
                onClick={() =>
                  trackLandingEvent({
                    name: "landing_testimonial_clicked",
                    properties: { source: t.source },
                  })
                }
              >
                <img
                  className="tm-avatar"
                  src={t.avatar}
                  alt=""
                  loading="lazy"
                />
                <span className="tm-who">
                  <span className="tm-name">{t.author}</span>
                  <span className="tm-byline">{t.byline}</span>
                </span>
                <HugeiconsIcon
                  icon={NewTwitterIcon}
                  className="tm-source"
                  aria-hidden
                />
              </a>
            </figcaption>
          </figure>
        ))}
      </div>
      <div className="tm-controls">
        <button
          type="button"
          aria-label="Previous testimonial"
          onClick={() => move(-1)}
        >
          <ChevronLeft />
        </button>
        <span className="tm-position">
          {index + 1} / {count}
        </span>
        <button
          type="button"
          aria-label="Next testimonial"
          onClick={() => move(1)}
        >
          <ChevronRight />
        </button>
        {!reduced && (
          <button
            type="button"
            className="tm-play"
            aria-label={paused ? "Play testimonials" : "Pause testimonials"}
            onClick={() => setPaused((p) => !p)}
          >
            <HugeiconsIcon
              icon={paused ? PlayIcon : PauseIcon}
              size={14}
              aria-hidden
            />
          </button>
        )}
      </div>
    </section>
  );
}
