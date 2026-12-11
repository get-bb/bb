import { useEffect, useState } from "react";
import { isScreenPainted, whenScreenPainted } from "@/lib/screen-paint";

export function useScreenPainted(): boolean {
  const [painted, setPainted] = useState(isScreenPainted);
  useEffect(() => {
    if (painted) return;
    let live = true;
    void whenScreenPainted().then(() => {
      if (live) setPainted(true);
    });
    return () => {
      live = false;
    };
  }, [painted]);
  return painted;
}
