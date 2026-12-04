import { memo } from "react";

import { providerInstanceInitials } from "~/model/state/providerInstanceDisplay";

import { ClaudeAI, GeminiIcon, Icon, OpenAI } from "../Icons";
import { modelVendor, type ModelMaker } from "../../modelVendors"; // do-code

import { cn } from "~/lib/utils";

// do-code: a model is drawn with its maker's glyph, read from the model's id; a maker without one
// gets the vendor's initials, and a model of no known vendor the initials of `fallbackName`.
const ICON_BY_MAKER: Record<ModelMaker, Icon> = {
  anthropic: ClaudeAI,
  openai: OpenAI,
  google: GeminiIcon,
};

export const ModelIcon = memo(function ModelIcon(props: {
  /** The model's id (`provider/model`), whose maker's glyph is drawn. */
  model?: string | null | undefined;
  /** Whose initials stand in where the model's maker is not known. */
  fallbackName: string;
  size?: "default" | "compact";
  className?: string;
  iconClassName?: string;
}) {
  const vendor = modelVendor(props.model);
  const Icon = vendor?.maker ? ICON_BY_MAKER[vendor.maker] : null;
  // A gateway's label is "<maker> via <gateway>": the initials are the maker's alone, so a
  // grok model reads "XA", not "XAVO".
  const initialsOf = vendor?.label.split(" via ")[0] ?? props.fallbackName;
  const iconClassName = cn(
    props.size === "compact" && "size-3.5",
    props.iconClassName,
  );

  return (
    <span
      className={cn(
        "relative isolate z-30 inline-flex shrink-0 items-center justify-center overflow-visible",
        props.className,
      )}
    >
      {Icon ? (
        <Icon className={cn("size-5 shrink-0", iconClassName)} aria-hidden />
      ) : (
        // Centered in its box, which the caller may size like a glyph (size-3.5, say). The
        // initials are capitals, so their line is trimmed to cap height: a plain line box keeps
        // room for descenders and draws capitals high. Without text-box, a nudge stands in.
        <span
          className={cn(
            "inline-flex items-center justify-center text-3xs font-semibold leading-none",
            iconClassName,
          )}
        >
          <span className="block [text-box:trim-both_cap_alphabetic] supports-[not(text-box:trim-both_cap_alphabetic)]:translate-y-[0.1em]">
            {providerInstanceInitials(initialsOf)}
          </span>
        </span>
      )}
    </span>
  );
});
