import type { PostHog } from "posthog-js";
import { useEffect } from "react";
import type { ArrivalSource } from "./arrival-source";
import { POSTHOG_PROXY_PATH, POSTHOG_UI_HOST } from "./posthog-proxy";
import type { CtaPlacement, MobileAppPlatform } from "./site";
import type { TestimonialSource } from "./testimonials";

type LandingEvent =
  | {
      name: "landing_github_clicked";
      properties: { placement: CtaPlacement };
    }
  | {
      name: "landing_marketplace_clicked";
      properties: { placement: CtaPlacement };
    }
  | {
      name: "landing_discord_clicked";
      properties: { placement: CtaPlacement };
    }
  | {
      name: "landing_x_clicked";
      properties: { placement: CtaPlacement };
    }
  | {
      name: "landing_cli_command_copied";
      properties: { placement: CtaPlacement; command: string };
    }
  | {
      name: "landing_section_viewed";
      properties: { section: string };
    }
  | {
      name: "landing_testimonial_clicked";
      properties: { source: TestimonialSource };
    }
  | {
      name: "landing_send_to_computer_clicked";
      properties: { placement: CtaPlacement };
    }
  | {
      name: "landing_mobile_app_clicked";
      properties: { placement: CtaPlacement; platform: MobileAppPlatform };
    }
  | {
      name: "guide_prompt_copied";
      properties: {
        guide: string;
        placement: "hero" | "handoff" | "step";
      };
    }
  | {
      name: "landing_email_subscribed";
      properties: { placement: CtaPlacement };
    }
  | {
      name: "marketplace_page_viewed";
      properties: {
        category?: string;
        sort: "featured" | "recently-added" | "most-installed";
        author?: string;
      };
    }
  | {
      name: "marketplace_plugin_detail_viewed";
      properties: {
        plugin_id: string;
        entry_id: string;
        arrival_source: ArrivalSource;
      };
    }
  | {
      name: "marketplace_install_command_copied";
      properties: { plugin_id: string; entry_id: string };
    };

let client: PostHog | null = null;
let loading = false;
const pendingEvents: LandingEvent[] = [];

function initAnalytics(): void {
  if (loading || typeof window === "undefined") {
    return;
  }
  const key = import.meta.env.VITE_POSTHOG_KEY;
  if (!key) {
    return;
  }
  loading = true;
  const internalUser =
    new URLSearchParams(window.location.search).get("bb_internal") === "1";
  void import("posthog-js").then(({ default: posthog }) => {
    posthog.init(key, {
      api_host: POSTHOG_PROXY_PATH,
      ui_host: POSTHOG_UI_HOST,
      autocapture: false,
      capture_pageview: true,
      capture_pageleave: true,
    });
    if (internalUser) {
      posthog.register({ internal_user: true });
    }
    client = posthog;
    for (const event of pendingEvents.splice(0)) {
      client.capture(event.name, event.properties);
    }
  });
}

export function useInitAnalytics(): void {
  useEffect(() => {
    initAnalytics();
  }, []);
}

export type VisitIds = {
  distinctId: string;
  sessionId: string | null;
};

export function readVisitIds(): VisitIds | null {
  if (!client) {
    return null;
  }
  const distinctId = client.get_distinct_id();
  if (!distinctId) {
    return null;
  }
  return { distinctId, sessionId: client.get_session_id() || null };
}

export function trackLandingEvent(event: LandingEvent): void {
  if (client) {
    client.capture(event.name, event.properties);
  } else if (loading) {
    pendingEvents.push(event);
  }
}
