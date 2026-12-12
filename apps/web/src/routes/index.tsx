import { createFileRoute } from "@tanstack/react-router";

import homeCss from "../landing/home.css?url";
import { LayeredMark } from "../landing/layered-mark";
import changelogMd from "../../../../CHANGELOG.md?raw";
import { RELEASE_META } from "../../../../changelog-metadata";
import { useInitAnalytics } from "../landing/analytics";
import { useSectionViews } from "../landing/section-views";
import figmaLogo from "../assets/company-logos/figma.svg";
import linearLogo from "../assets/company-logos/linear.svg";
import metaLogo from "../assets/company-logos/meta.svg";
import microsoftLogo from "../assets/company-logos/microsoft.svg";
import shopifyLogo from "../assets/company-logos/shopify.svg";
import vercelLogo from "../assets/company-logos/vercel.svg";

import { parseChangelog } from "../../../../changelog-parser";
import { ChevronRight } from "../landing/app-mock-parts";
import { MarketplaceLink, SubscribeSection } from "../landing/cta";
import heroWindowCss from "../landing/hero-window.css?url";
import { siteHeadLinks } from "../landing/page-head";
import { Testimonials } from "../landing/testimonials";
import { SiteFooter, SiteNav } from "../landing/site-chrome";
import {
  AgentRow,
  InstallOptions,
  PluginMorph,
  useScrollReveal,
} from "../landing/landing-visuals";
import {
  DISCORD_URL,
  DOWNLOAD_PHONES_PATH,
  GITHUB_URL,
  OG_DESCRIPTION,
  SITE_DESCRIPTION,
  X_URL,
  unfurlMeta,
} from "../landing/site";

const COMPANIES = [
  ["Meta", metaLogo],
  ["Microsoft", microsoftLogo],
  ["Figma", figmaLogo],
  ["Vercel", vercelLogo],
  ["Shopify", shopifyLogo],
  ["Linear", linearLogo],
] as const;

const [LATEST_RELEASE] = parseChangelog(changelogMd);
if (!LATEST_RELEASE) {
  throw new Error("CHANGELOG.md must contain at least one release");
}
const LATEST_RELEASE_META = RELEASE_META[LATEST_RELEASE.version];
if (!LATEST_RELEASE_META) {
  throw new Error(
    `Latest release ${LATEST_RELEASE.version} must have presentation metadata`,
  );
}
const LATEST_RELEASE_URL = `/changelog#${LATEST_RELEASE.version.replaceAll(".", "-")}`;

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "bb: agentic IDE · The IDE that builds itself" },
      { name: "description", content: SITE_DESCRIPTION },
      ...unfurlMeta("bb", OG_DESCRIPTION, "/"),
    ],
    links: siteHeadLinks(heroWindowCss, homeCss),
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "Organization",
              "@id": "https://getbb.app/#organization",
              name: "bb",
              url: "https://getbb.app/",
              logo: "https://getbb.app/brand/bb-logo-flat-black.png",
              sameAs: [GITHUB_URL, X_URL, DISCORD_URL],
            },
            {
              "@type": "SoftwareApplication",
              "@id": "https://getbb.app/#software",
              name: "bb",
              url: "https://getbb.app/",
              description: SITE_DESCRIPTION,
              applicationCategory: "DeveloperApplication",
              operatingSystem: ["macOS", "Windows", "Linux"],
              isAccessibleForFree: true,
              offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
              publisher: { "@id": "https://getbb.app/#organization" },
              sameAs: [GITHUB_URL, X_URL, DISCORD_URL],
            },
          ],
        }).replace(/</g, "\\u003c"),
      },
    ],
  }),
  component: LandingRoute,
});

function LandingRoute() {
  useInitAnalytics();
  return <LandingPage />;
}

function LandingPage() {
  useScrollReveal();
  useSectionViews();

  return (
    <div className="wrap home">
      <SiteNav path="/" />
      <main>
        <header className="home-intro">
          <div className="intro-copy">
            <a
              className="release-link"
              href={LATEST_RELEASE_URL}
              title={LATEST_RELEASE_META.headline}
            >
              <span>v{LATEST_RELEASE.version}</span>
              What's new <ChevronRight />
            </a>
            <h1>
              The IDE that
              <br /> builds itself.
            </h1>
            <p>
              Run all your coding agents in one workspace. Customize it with a
              plugin or a prompt.
            </p>
            <InstallOptions placement="hero" />
          </div>
          <LayeredMark />
        </header>
        <AgentRow />
        <section
          id="workspace"
          className="workspace-demo"
          aria-labelledby="workspace-heading"
          data-section="make-it-yours"
        >
          <h2 id="workspace-heading">
            The infinitely customizable AI workspace.
          </h2>
          <PluginMorph />
          <div className="workspace-notes">
            <div data-section="hand-off">
              <h3>Work in parallel.</h3>
              <p>
                Ask Claude Code to plan a fix, Cursor to build it, and Codex to
                review the diff. Follow the handoffs in one thread.
              </p>
            </div>
            <div>
              <h3>Make it yours.</h3>
              <p>
                Describe what you need and an agent can build it right inside
                bb. Or install a plugin from the community.
              </p>
              <MarketplaceLink placement="customize">
                Explore 500+ plugins &rarr;
              </MarketplaceLink>
            </div>
            <div data-section="start-anywhere">
              <h3>Take it with you.</h3>
              <p>
                Your agents keep working on your machine. Get notified on your
                phone when a decision needs you.
              </p>
              <a href={DOWNLOAD_PHONES_PATH}>Get the mobile app &rarr;</a>
            </div>
          </div>
        </section>
        <section
          className="builders"
          aria-label="Used by builders at"
          data-section="logos"
        >
          <h2>Used by builders at</h2>
          <ul>
            {COMPANIES.map(([name, logo]) => (
              <li key={name}>
                <img src={logo} width={23} height={23} alt="" />
                {name}
              </li>
            ))}
          </ul>
        </section>
        <Testimonials />
        <section className="home-close" data-section="closer" data-reveal>
          <h2>Get bb.</h2>
          <p>Free to use. Run it on your own machine.</p>
          <InstallOptions placement="closer" />
        </section>
        <SubscribeSection
          reveal
          blurb={
            <>Product updates and what we&rsquo;re building next. No spam.</>
          }
        />
      </main>
      <SiteFooter current="/" />
    </div>
  );
}
