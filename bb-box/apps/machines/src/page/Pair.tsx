/**
 * `/pair?code=…`, where the program on a computer sends its owner (Machines' pairing link,
 * `BB_MACHINES_PAIR_PAGE`), and where a code typed on Computers goes. The page looks the code
 * up, says which computer is asking and what it would be let do, and pairs it only when the
 * person presses Confirm: opening the link does nothing by itself.
 */
import { Button } from "@astryxdesign/core/Button";
import {
  MetadataList,
  MetadataListItem,
} from "@astryxdesign/core/MetadataList";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { BbError, type Client } from "@bb-box/app-kit/frontend";
import { useCall } from "@bb-box/app-kit/react";
import { Page, Refusal } from "@bb-box/ui";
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
    <Button label="Go to Computers" variant="secondary" onClick={done} />
  );

  if (paired !== undefined) {
    return (
      <Page
        data-pair-state="connected"
        title={`${paired.name} is connected`}
        description={`Your threads can work on it while the program on it is running.${paired.readOnly ? " It is read-only: they can read files but not change them." : ""} To rename it, share it or remove it, go to Computers.`}
      >
        <div className="mx-actions">{back}</div>
      </Page>
    );
  }

  if (lookup.data === undefined) {
    if (lookup.error === undefined) {
      return (
        <div className="mx-waiting">
          <Spinner size="md" label="Looking up the code" />
        </div>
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
        description={
          <span role="alert">
            {unknown
              ? "That code is not valid or has expired. Codes last ten minutes and work once. Run the command on the computer again for a new one."
              : lookup.error.message}
          </span>
        }
      >
        <Text as="p" type="body" color="secondary" className="mx-mono">
          {code}
        </Text>
        <div className="mx-actions">
          {unknown ? null : (
            <Button
              label="Try again"
              variant="primary"
              onClick={lookup.reload}
            />
          )}
          {back}
        </div>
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  /**
   * Cancel refuses the request: the program asking hears so and stops, and the code stops
   * counting among its address's waiting ones at once. A code gone meanwhile is as good.
   */
  const refuse = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await machines.call("pairing.refuse", { code: pairing.code });
    } catch (failure) {
      if (!(failure instanceof BbError && failure.name === "NotFound")) {
        setError(
          failure instanceof Error ? failure.message : "Something went wrong.",
        );
        setBusy(false);
        return;
      }
    }
    cancel();
  };

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onPaired(await machines.call("pairing.confirm", { code: pairing.code }));
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Something went wrong.",
      );
      setBusy(false);
    }
  };

  return (
    <Page
      data-pair-state="asking"
      title="Connect this computer?"
      description="A computer is asking to be paired with your account. Confirm only if you started this yourself and the code matches the one it printed."
    >
      <div className="bbx-group-box mx-facts">
        <MetadataList
          aria-label="Computer asking to be paired"
          columns="single"
          label={{ position: "start", width: 112 }}
        >
          <MetadataListItem label="Name">{pairing.name}</MetadataListItem>
          <MetadataListItem label="Host name">
            {pairing.hostname}
          </MetadataListItem>
          <MetadataListItem label="System">
            {platformLabel(pairing.platform)}
          </MetadataListItem>
          <MetadataListItem label="Home folder">
            <span className="mx-mono">{pairing.home}</span>
          </MetadataListItem>
          <MetadataListItem label="Access">
            {pairing.readOnly
              ? "Read-only: agents can read files, but not change them or run commands."
              : "Full: threads can run commands there and read and change files, as the user who started its program."}
          </MetadataListItem>
          <MetadataListItem label="Code">
            <span className="mx-mono">{pairing.code}</span>
          </MetadataListItem>
        </MetadataList>
      </div>
      <Text as="p" type="body" color="secondary">
        Only threads you start use it, until you share it under Computers.
        Sharing it shares what is on it: whoever you share it with runs commands
        there as that user.
      </Text>
      {error !== undefined && <Refusal>{error}</Refusal>}
      <div className="mx-actions">
        <Button
          label="Confirm"
          variant="primary"
          isLoading={busy}
          onClick={() => void confirm()}
        />
        <Button
          label="Cancel"
          variant="ghost"
          isDisabled={busy}
          onClick={() => void refuse()}
        />
      </div>
    </Page>
  );
}
