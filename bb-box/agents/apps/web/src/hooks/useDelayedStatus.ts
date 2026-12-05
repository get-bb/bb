import { createDelayedStatus, type ShownStatus } from "~/model/delayedStatus";
import { useEffect, useState } from "react";

export function useDelayedStatus<A>(key: string, value: A | null): A | null {
  const [shown, setShown] = useState<ShownStatus<A> | null>(null);
  const [status] = useState(() => createDelayedStatus<A>(setShown));
  useEffect(() => () => status.dispose(), [status]);
  useEffect(() => {
    status.update(key, value);
  }, [status, key, value]);
  return shown?.key === key ? shown.value : null;
}
