/**
 * `/pair?code=…`, where the program on a computer sends its owner (Machines' pairing link,
 * `BB_MACHINES_PAIR_PAGE`), and where a code typed on Computers goes. The page looks the code
 * up, says which computer is asking and what it would be let do, and pairs it only when the
 * person presses Confirm: opening the link does nothing by itself.
 */
import { Button } from "@astryxdesign/core/Button";
import { Spinner } from "@astryxdesign/core/Spinner";
import { BbError, type Client } from "@bb-box/app-kit/frontend";
import { useCall } from "@bb-box/app-kit/react";
import { Card, MetaLine, Note, Page, Refusal, Row } from "@bb-box/ui";
import { useState } from "react";
import type { MachinesApi } from "../api.ts";
import { platformLabel, type Machine, type Pairing } from "./words.ts";

export function Pair({
  machines,
  code,
  done,
}: {
  readonly machines: Client<MachinesApi>;
  readonly code: string;
  /** Back to Computers. */
  readonly done: () => void;
}) {
  const lookup = useCall(machines, "pairing.get", { code });
  const [paired, setPaired] = useState<Machine | undefined>(undefined);
  const back = (
    <Button
      size="sm"
      label="Go to Computers"
      variant="secondary"
      onClick={done}
    />
  );

  if (paired !== undefined) {
    return (
      <Page data-pair-state="connected" title={`${paired.name} is connected`}>
        <Card>
          <Row
            title="Ready for your threads"
            strong
            description={`Your threads can work on it while the program on it is running.${paired.readOnly ? " It is read-only: they can read files but not change them." : ""} To rename it, share it or remove it, go to Computers.`}
            under={<div className="mx-actions">{back}</div>}
          />
        </Card>
      </Page>
    );
  }

  if (lookup.data === undefined) {
    if (lookup.error === undefined) {
      return (
        <Page title="Connect a computer">
          <Card>
            <Row
              start={<Spinner size="sm" label="Looking up the code" />}
              title="Looking up the code"
            />
          </Card>
        </Page>
      );
    }
    const unknown =
      lookup.error instanceof BbError && lookup.error.name === "NotFound";
    return (
      <Page
        data-pair-state="refused"
        title={
          unknown ? "This code is not valid" : "The code could not be looked up"
        }
      >
        <Card>
          <Row
            title={<code className="mx-mono">{code}</code>}
            description={
              <span role="alert">
                {unknown
                  ? "That code is not valid or has expired. Codes last ten minutes and work once. Run the command on the computer again for a new one."
                  : lookup.error.message}
              </span>
            }
            under={
              <div className="mx-actions">
                {back}
                {!unknown && (
                  <Button
                    size="sm"
                    label="Try again"
                    variant="primary"
                    onClick={lookup.reload}
                  />
                )}
              </div>
            }
          />
        </Card>
      </Page>
    );
  }

  return (
    <Asking
      machines={machines}
      pairing={lookup.data}
      onPaired={setPaired}
      cancel={done}
    />
  );
}

function Asking({
  machines,
  pairing,
  onPaired,
  cancel,
}: {
  readonly machines: Client<MachinesApi>;
  readonly pairing: Pairing;
  readonly onPaired: (machine: Machine) => void;
  readonly cancel: () => void;
}) {
  const [busy, setBusy] = useState<"confirm" | "cancel" | undefined>();
  const [error, setError] = useState<string | undefined>(undefined);

  /**
   * Cancel refuses the request: the program asking hears so and stops, and the code stops
   * counting among its address's waiting ones at once. A code gone meanwhile is as good.
   */
  const refuse = async () => {
    if (busy) return;
    setBusy("cancel");
    setError(undefined);
    try {
      await machines.call("pairing.refuse", { code: pairing.code });
    } catch (failure) {
      if (!(failure instanceof BbError && failure.name === "NotFound")) {
        setError(
          failure instanceof Error ? failure.message : "Something went wrong.",
        );
        setBusy(undefined);
        return;
      }
    }
    cancel();
  };

  const confirm = async () => {
    if (busy) return;
    setBusy("confirm");
    setError(undefined);
    try {
      onPaired(await machines.call("pairing.confirm", { code: pairing.code }));
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Something went wrong.",
      );
      setBusy(undefined);
    }
  };

  return (
    <Page
      data-pair-state="asking"
      title="Connect this computer?"
      description="A computer is asking to be paired with your account. Confirm only if you started this yourself and the code matches the one it printed."
    >
      <div className="mx-pair">
        <Note title="Who can use it">
          Only threads you start use it, until you share it under Computers.
          Sharing it shares what is on it: whoever you share it with runs
          commands there as that user.
        </Note>
        <Card>
          <Row
            title={pairing.name}
            strong
            description={
              <MetaLine>
                {pairing.hostname !== pairing.name && (
                  <span>{pairing.hostname}</span>
                )}
                <span>{platformLabel(pairing.platform)}</span>
                <span>home {pairing.home}</span>
              </MetaLine>
            }
          />
          <Row
            title="Access"
            description={
              pairing.readOnly
                ? "Read-only: threads can read files, but not change them or run commands."
                : "Threads can run commands and read and change files as the user who started the program."
            }
          />
          <Row
            title="Pairing code"
            description={<code className="mx-mono">{pairing.code}</code>}
            under={
              <>
                {error !== undefined && <Refusal>{error}</Refusal>}
                <div className="mx-actions">
                  <Button
                    size="sm"
                    label="Cancel"
                    variant="secondary"
                    isLoading={busy === "cancel"}
                    isDisabled={busy === "confirm"}
                    onClick={() => void refuse()}
                  />
                  <Button
                    size="sm"
                    label="Confirm"
                    variant="primary"
                    isLoading={busy === "confirm"}
                    isDisabled={busy === "cancel"}
                    onClick={() => void confirm()}
                  />
                </div>
              </>
            }
          />
        </Card>
      </div>
    </Page>
  );
}
