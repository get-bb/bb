/**
 * Machines' page in bb box's shell (docs/app-page.md): Computers at `/`, the member's own
 * computers, those shared with them, and how to connect one; and `/pair?code=…`, where a
 * computer being paired sends its owner to confirm it. Calls Machines' API as the member.
 */
import { connect } from "@bb-box/app-kit/frontend";
import {
  SessionProvider,
  useMembers,
  useSession,
  useTheme,
} from "@bb-box/app-kit/react";
import { Sheet, UiProvider } from "@bb-box/ui";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { MachinesApi } from "./api.ts";
import { Computers } from "./page/Computers.tsx";
import { Pair } from "./page/Pair.tsx";
import { pairingCode } from "./code.ts";
import { pairingCodeOf } from "./page/words.ts";
import "./page/machines.css";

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
  // For their names and the share dialog. Until the first answer (or if none comes), nobody: a
  // name is then said as "Someone no longer here".
  const people = useMembers();
  const members = people.data ?? [];
  const page = pageOf(address);
  const title = page === "computers" ? "Machines" : "Connect a computer";
  useEffect(() => session.setTitle(title), [session, title]);
  return (
    <UiProvider mode={useTheme()}>
      <Sheet>
        {page === "computers" ? (
          <Computers
            machines={machines}
            me={session.me}
            members={members}
            membersRead={
              people.data !== undefined || people.error !== undefined
            }
            pair={(code) =>
              go(`/pair?code=${encodeURIComponent(pairingCode(code))}`)
            }
          />
        ) : (
          <Pair
            key={page.code}
            machines={machines}
            code={page.code}
            done={() => go("/")}
          />
        )}
      </Sheet>
    </UiProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <SessionProvider session={bb}>
    <Machines />
  </SessionProvider>,
);
