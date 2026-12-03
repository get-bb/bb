/**
 * Do Code's own: `/pair?code=…`, where the program on a computer sends its owner. The page
 * looks the code up, says which computer is asking and what it would be let do, and pairs it
 * when the person confirms. The route has already sent a signed-out visitor to sign in.
 */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { NOT_AVAILABLE_YET } from "@do-code/client/page";

import { DO_CODE_APP_NAME } from "../../doCode";
import { StandalonePage, StandalonePageHeader } from "~/components/common/StandalonePage";
import { errorMessage, useApiQuery } from "./api";
import { machinesApi, platformLabel, type Machine, type Pairing } from "./MachinesModel";
import { useDoCodeWorkspaces, workspaceLabel } from "./workspaces";

/** The code of `/pair?code=…`, or `null` when the link has none. */
export function pairingCodeOf(search: unknown): string | null {
  const code = (search as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "number") return String(code);
  return typeof code === "string" && code.trim().length > 0 ? code.trim() : null;
}

function Heading({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return <StandalonePageHeader eyebrow={DO_CODE_APP_NAME} title={title} description={children} />;
}

/** Astryx's Button renders `as` with an `href`; the router's link takes `to`. */
function RouterLink({ href, ...props }: { readonly href: string } & Record<string, unknown>) {
  return <Link to={href} {...props} />;
}

const ComputersLink = ({ children }: { readonly children: string }) => (
  <Button label={children} variant="secondary" href="/settings/computers" as={RouterLink} />
);

export function PairComputerPage({ code }: { readonly code: string }) {
  const lookup = useApiQuery(`pairing:${code}`, (signal) => machinesApi.pairing(code, signal));
  const [paired, setPaired] = useState<Machine | null>(null);

  if (paired !== null) {
    return (
      <StandalonePage tone="pairing">
        <div data-pair-state="connected">
          <Heading title={`${paired.name} is connected`}>
            Your threads can work on it while the program on it is running.
            {paired.readOnly ? " It is read-only: they can read files but not change them." : ""} To
            rename it, share it with a team or remove it, go to Computers.
          </Heading>
          <div className="mt-6 flex flex-wrap items-center gap-2">
            <ComputersLink>Go to Computers</ComputersLink>
          </div>
        </div>
      </StandalonePage>
    );
  }

  if (lookup.data === undefined) {
    if (lookup.error === null) {
      return (
        <StandalonePage tone="brand">
          <Spinner size="md" label="Looking up the code" />
        </StandalonePage>
      );
    }
    // Connecting a computer is not served here yet: said as that, not as a code that is wrong.
    if (lookup.error.code === "NotServed") {
      return (
        <StandalonePage tone="error">
          <div data-pair-state="not-served">
            <Heading title="Connect a computer">
              <span role="alert">{NOT_AVAILABLE_YET}</span>
            </Heading>
            <div className="mt-6 flex flex-wrap items-center gap-2">
              <ComputersLink>Go to Computers</ComputersLink>
            </div>
          </div>
        </StandalonePage>
      );
    }
    const unknown = lookup.error.status === 404;
    return (
      <StandalonePage tone="error">
        <div data-pair-state="refused">
          <Heading title={unknown ? "This code is not valid" : "The code could not be looked up"}>
            {unknown ? (
              <>
                <span role="alert">That code is not valid or has expired.</span> Codes last ten
                minutes and work once. Run the command on the computer again for a new one.
              </>
            ) : (
              <span role="alert">{lookup.error.message}</span>
            )}
          </Heading>
          <p className="mt-4 font-mono text-sm text-muted-foreground">{code}</p>
          <div className="mt-6 flex flex-wrap items-center gap-2">
            {unknown ? null : (
              <Button label="Try again" variant="primary" onClick={() => void lookup.reload()} />
            )}
            <ComputersLink>Go to Computers</ComputersLink>
          </div>
        </div>
      </StandalonePage>
    );
  }

  return <ConfirmPairing pairing={lookup.data} onPaired={setPaired} />;
}

function ConfirmPairing({
  pairing,
  onPaired,
}: {
  readonly pairing: Pairing;
  readonly onPaired: (machine: Machine) => void;
}) {
  const state = useDoCodeWorkspaces();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen =
    state.workspaces.find((workspace) => workspace.id === chosenId) ?? state.personal ?? null;

  const confirm = async () => {
    if (chosen === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      onPaired(await machinesApi.pair(pairing.code, { workspaceId: chosen.id }));
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };

  const facts: ReadonlyArray<readonly [string, ReactNode]> = [
    ["Name", pairing.name],
    ["Host name", pairing.hostname],
    ["System", platformLabel(pairing.platform)],
    ["Home folder", <span className="font-mono text-xs">{pairing.home}</span>],
    [
      "Access",
      pairing.readOnly
        ? "Read-only: agents can read files, but not change them or run commands."
        : "Full: agents can run commands and read and change files as you can.",
    ],
    ["Code", <span className="font-mono">{pairing.code}</span>],
  ];

  return (
    <StandalonePage tone="brand">
      <div data-pair-state="asking">
        <Heading title="Connect this computer?">
          A computer is asking to be paired with your account. Confirm only if you started this
          yourself and the code matches the one it printed.
        </Heading>
        <dl
          aria-label="Computer asking to be paired"
          className="mt-6 divide-y divide-border rounded-lg border border-border text-sm"
        >
          {facts.map(([term, value]) => (
            <div key={term} className="flex gap-4 px-3 py-2.5 sm:px-4">
              <dt className="w-28 shrink-0 text-muted-foreground">{term}</dt>
              <dd className="min-w-0 flex-1 break-words text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-5">
          <Selector
            presentation="adaptive"
            label="Workspace"
            description="Only threads you start use the computer, in any workspace. Paired into a team, it can later be shared with that team under Computers."
            width="100%"
            placeholder="Loading"
            isDisabled={busy || chosen === null}
            options={state.workspaces.map((workspace) => ({
              value: workspace.id,
              label: workspaceLabel(workspace),
            }))}
            value={chosen?.id ?? ""}
            onChange={setChosenId}
          />
        </div>
        {state.error !== null ? (
          <Banner className="mt-4" status="error" role="alert" title={state.error} />
        ) : null}
        {error !== null ? (
          <Banner className="mt-4" status="error" role="alert" title={error} />
        ) : null}
        <div className="mt-6 flex flex-wrap items-center gap-2">
          <Button
            label="Confirm"
            variant="primary"
            isDisabled={chosen === null}
            isLoading={busy}
            onClick={() => void confirm()}
          />
          <Button
            label="Cancel"
            variant="ghost"
            isDisabled={busy}
            href="/settings/computers"
            as={RouterLink}
          />
        </div>
      </div>
    </StandalonePage>
  );
}
