/**
 * Machines' page in bb box's shell (docs/app-page.md): Computers at `/`, the member's own
 * computers, those shared with them, and how to connect one; and `/pair?code=…`, where a
 * computer being paired sends its owner to confirm it. Calls Machines' API as the member.
 */
import { connect } from "@bb-box/app-kit/frontend";
import { SessionProvider, useSession, useTheme } from "@bb-box/app-kit/react";
import { Sheet, UiProvider } from "@bb-box/ui";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { MachinesApi } from "./api.ts";
import { Computers } from "./page/Computers.tsx";
import { Pair } from "./page/Pair.tsx";
import { pairingCodeOf } from "./page/words.ts";

const bb = await connect();
const machines = bb.api<MachinesApi>("app.bb.machines");

/** The page an address shows: the pairing page with its code, or Computers. */
const pageOf = (address: string): { code: string } | "computers" => {
  const code = address.startsWith("/pair") ? pairingCodeOf(address) : null;
  return code === null ? "computers" : { code };
};

function Machines() {
  const session = useSession();
  const [address, setAddress] = useState(session.path);
  useEffect(() => session.onNavigate(setAddress), [session]);
  const go = (to: string) => {
    session.navigate(to);
    setAddress(to);
  };
  const members = useMembers();
  const page = pageOf(address);
  const title = page === "computers" ? "Computers" : "Connect a computer";
  useEffect(() => session.setTitle(title), [session, title]);
  return (
    <UiProvider mode={useTheme()}>
      <Sheet>
        {page === "computers" ? (
          <Computers
            machines={machines}
            me={session.me}
            members={members}
            pair={(code) => go(`/pair?code=${encodeURIComponent(code.toUpperCase())}`)}
          />
        ) : (
          <Pair key={page.code} machines={machines} code={page.code} done={() => go("/")} />
        )}
      </Sheet>
    </UiProvider>
  );
}

/**
 * Everyone in the workspace, for their names and the share dialog: asked again when the frame
 * has the focus back, as the list of computers is. Until the first answer, nobody.
 */
function useMembers() {
  const session = useSession();
  const [members, setMembers] = useState<Awaited<ReturnType<typeof session.members>>>([]);
  useEffect(() => {
    let current = true;
    const read = () =>
      void session.members().then(
        (all) => current && setMembers(all),
        // Names are then said as "Someone no longer here" until the next read.
        (failure: unknown) => console.warn("machines: members not read", failure),
      );
    read();
    window.addEventListener("focus", read);
    return () => {
      current = false;
      window.removeEventListener("focus", read);
    };
  }, [session]);
  return members;
}

createRoot(document.getElementById("root")!).render(
  <SessionProvider session={bb}>
    <Machines />
  </SessionProvider>,
);
