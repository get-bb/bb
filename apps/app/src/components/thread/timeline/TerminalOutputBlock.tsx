import { useMemo } from "react";
import Convert from "ansi-to-html";
import { getUiLocale } from "@/lib/ui-i18n";
import { cn } from "@bb/shared-ui/lib/utils";
import { sanitizeTerminalOutput } from "@bb/text-utils";
import { getDetailScrollMaxHeightClass } from "../../ui/detail-scroll-size.js";
import { TimelineDetailScroll } from "./TimelineDetailScroll.js";

export interface TerminalOutputBlockProps {
  output: string;
  commandLine: string;
  exitCode: number | null;
  metadataLines: readonly string[];
  streaming: boolean;
}

const ANSI_THEME_COLORS: Record<number, string> = {
  0: "var(--ansi-0)",
  1: "var(--ansi-1)",
  2: "var(--ansi-2)",
  3: "var(--ansi-3)",
  4: "var(--ansi-4)",
  5: "var(--ansi-5)",
  6: "var(--ansi-6)",
  7: "var(--ansi-7)",
  8: "var(--ansi-8)",
  9: "var(--ansi-9)",
  10: "var(--ansi-10)",
  11: "var(--ansi-11)",
  12: "var(--ansi-12)",
  13: "var(--ansi-13)",
  14: "var(--ansi-14)",
  15: "var(--ansi-15)",
};
const ANSI_COLOR_INDEXES = Object.keys(ANSI_THEME_COLORS).map(Number);
const BACKGROUND_RESET_STYLE = "background-color:var(--background)";
const BACKGROUND_RESET_CONTRAST_STYLE = `${BACKGROUND_RESET_STYLE};color:var(--foreground)`;

function addBackgroundContrastColors(html: string): string {
  if (!html.includes("background-color:")) return html;

  let out = html;
  for (const colorIndex of ANSI_COLOR_INDEXES) {
    const backgroundStyle = `background-color:var(--ansi-${colorIndex})`;
    out = out.replaceAll(
      backgroundStyle,
      `${backgroundStyle};color:var(--ansi-bg-fg-${colorIndex})`,
    );
  }
  return out.replaceAll(
    BACKGROUND_RESET_STYLE,
    BACKGROUND_RESET_CONTRAST_STYLE,
  );
}

const ANSI_TO_HTML = new Convert({
  escapeXML: true,
  newline: false,
  stream: false,
  fg: "var(--muted-foreground)",
  bg: "var(--background)",
  colors: ANSI_THEME_COLORS,
});

export function TerminalOutputBlock({
  commandLine,
  exitCode,
  metadataLines,
  output,
  streaming,
}: TerminalOutputBlockProps) {
  const renderedOutputHtml = useMemo(
    () =>
      output.length > 0
        ? addBackgroundContrastColors(
            ANSI_TO_HTML.toHtml(sanitizeTerminalOutput(output)),
          )
        : null,
    [output],
  );

  const showExitCode = exitCode !== null;

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="px-4 py-3 font-mono text-xs leading-tight text-foreground opacity-70">
        {commandLine ? (
          <div
            className={cn(
              "overflow-auto whitespace-pre-wrap break-words",
              getDetailScrollMaxHeightClass("base"),
            )}
          >
            {commandLine}
          </div>
        ) : null}
        {metadataLines.map((line, index) => (
          <div key={`${index}:${line}`} className="mt-1 text-muted-foreground">
            {line}
          </div>
        ))}
        {renderedOutputHtml ? (
          <TimelineDetailScroll
            size="base"
            streaming={streaming}
            className="mt-1.5"
            scrollClassName="whitespace-pre leading-tight text-muted-foreground"
          >
            <div dangerouslySetInnerHTML={{ __html: renderedOutputHtml }} />
          </TimelineDetailScroll>
        ) : null}
        {showExitCode ? (
          <div className="mt-1.5 font-mono text-xs leading-tight text-muted-foreground">
            {getUiLocale() === "ja" ? (
              <>終了コード {exitCode}</>
            ) : (
              <>exit code {exitCode}</>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
