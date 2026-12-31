import type { ProviderInfo } from "@bb/domain";
import {
  getProviderIconTintStyle,
  type ProviderIconComponent,
} from "@/lib/provider-icon";

interface ProviderIconMarkProps {
  provider: Pick<ProviderInfo, "id" | "strings">;
  icon: ProviderIconComponent;
  model?: string | null;
  threadId?: string;
  className?: string;
}

export function ProviderIconMark({
  provider,
  icon: Mark,
  model,
  threadId,
  className,
}: ProviderIconMarkProps) {
  const tintStyle = getProviderIconTintStyle(provider);
  if (tintStyle === undefined) {
    return <Mark threadId={threadId} className={className} model={model} />;
  }
  return (
    <span
      className="contents"
      style={tintStyle}
      data-provider-icon-tint={provider.id}
    >
      <Mark threadId={threadId} className={className} model={model} />
    </span>
  );
}
