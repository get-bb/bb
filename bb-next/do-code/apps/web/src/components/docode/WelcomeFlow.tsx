/**
 * Do Code's own: the first run, where a new account is sent once it is made (`/welcome`).
 * Two short steps, then the app: sign in to the subscriptions threads will run on, and see
 * the computers they can work on. In the desktop app that computer connects by itself; in a
 * browser the step gives the command that connects one. Everything here is in Settings too.
 */
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary";
import { AntigravityIcon, ClaudeAI, GeminiIcon, GitHubIcon, OpenAI } from "../Icons";
import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  LaptopIcon,
  ServerIcon,
  SparklesIcon,
} from "~/lib/icons";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Spinner } from "@astryxdesign/core/Spinner";
import { api, useApiQuery } from "./api";
import { machinesApi, platformLabel, type Machine } from "./MachinesModel";
import {
  ModelKeyDialog,
  ModelSignInFlowDialog,
  type ModelProvider,
  type ModelProviderMethod,
  type ModelSignIn,
  type ModelSignInHolder,
} from "./ModelSignInsDialogs";
import { OnboardingHeading, OnboardingList, OnboardingPage, OnboardingRow } from "./OnboardingPage";

const STEPS = 2;
const HOLDER: ModelSignInHolder = { scope: "personal" };
/** How often the computers step asks whether one has connected. */
const MACHINES_POLL_MS = 3_000;

/** Whether this page is in Do Code's desktop app, which connects its computer on sign-in. */
export const inDesktopApp = () =>
  typeof navigator !== "undefined" && /\bElectron\//.test(navigator.userAgent);

function providerIcon(id: string): ReactNode {
  if (id === "anthropic") return <ClaudeAI className="size-4" />;
  if (id.startsWith("openai")) return <OpenAI className="size-4" />;
  if (id === "github-copilot") return <GitHubIcon className="size-4" />;
  if (id === "google-antigravity") return <AntigravityIcon className="size-4" />;
  if (id.startsWith("google")) return <GeminiIcon className="size-4" />;
  return <SparklesIcon className="size-4" />;
}

/**
 * What the provider calls the plan or the key, without the provider's name around it:
 * "Anthropic (Claude Pro/Max)" is "Claude Pro/Max". Nothing where it says no more than the name.
 */
function planName(provider: string, label: string): string | undefined {
  const inner =
    label.startsWith(`${provider} (`) && label.endsWith(")")
      ? label.slice(provider.length + 2, -1)
      : label;
  return inner === provider ? undefined : inner;
}

function Connected({ children = "Connected" }: { readonly children?: string }) {
  return <Badge variant="success" icon={<CheckIcon className="size-3" />} label={children} />;
}

export function WelcomeFlow({ next }: { readonly next: string }) {
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const finish = () => void navigate({ href: next, replace: true });
  return step === 0 ? (
    <SubscriptionsStep onNext={() => setStep(1)} />
  ) : (
    <ComputersStep onDone={finish} />
  );
}

type Chosen = { readonly provider: ModelProvider; readonly method: ModelProviderMethod };

function SubscriptionsStep({ onNext }: { readonly onNext: () => void }) {
  const providers = useApiQuery<{ providers: ModelProvider[] }>("providers", (signal) =>
    api.get("/model-access/providers", { signal }),
  );
  const signIns = useApiQuery<{ signIns: ModelSignIn[] }>("sign-ins:personal:me", (signal) =>
    api.get("/model-access/sign-ins", { query: { ...HOLDER }, signal }),
  );
  const [keys, setKeys] = useState(false);
  const [chosen, setChosen] = useState<Chosen | null>(null);

  const all = providers.data?.providers ?? [];
  const signedIn = new Set((signIns.data?.signIns ?? []).map((signIn) => signIn.provider));
  const byFeatured = (a: ModelProvider, b: ModelProvider) =>
    Number(b.featured) - Number(a.featured);
  const plans = all
    .filter((provider) => provider.methods.some((m) => m.kind === "subscription" && m.subscription))
    .toSorted(byFeatured);
  const withKeys = all.filter(
    (provider) => provider.featured && provider.methods.some((m) => m.kind === "key"),
  );

  const row = (provider: ModelProvider, kind: "subscription" | "key") => {
    const method = provider.methods.find((m) => m.kind === kind);
    if (method === undefined) return null;
    return (
      <OnboardingRow
        key={`${kind}:${provider.id}`}
        icon={providerIcon(provider.id)}
        title={provider.name}
        detail={planName(provider.name, method.label)}
        action={
          signedIn.has(provider.id) ? (
            <Connected />
          ) : (
            <Button
              label="Connect"
              aria-label={`Connect ${provider.name}`}
              size="sm"
              variant="secondary"
              onClick={() => setChosen({ provider, method })}
            />
          )
        }
      />
    );
  };

  const loading = providers.data === undefined && providers.error === null;
  const done = (signIn: ModelSignIn | undefined) => {
    void signIn;
    setChosen(null);
    void signIns.reload();
  };

  return (
    <OnboardingPage step={0} steps={STEPS}>
      <OnboardingHeading title="Bring your subscription">
        Threads run on your own plan.
      </OnboardingHeading>
      <div className="mt-5 space-y-2">
        {loading ? (
          <div className="flex justify-center py-3">
            <Spinner size="md" label="Loading" />
          </div>
        ) : null}
        {providers.error ? (
          <Banner status="error" role="alert" title={providers.error.message} />
        ) : null}
        {plans.length > 0 ? (
          <OnboardingList label="Subscriptions">
            {plans.map((provider) => row(provider, "subscription"))}
          </OnboardingList>
        ) : null}
        {keys && withKeys.length > 0 ? (
          <OnboardingList label="API keys">
            {withKeys.map((provider) => row(provider, "key"))}
          </OnboardingList>
        ) : null}
      </div>
      <div className="mt-5 flex items-center gap-2">
        {!keys && withKeys.length > 0 ? (
          <Button
            label="Use an API key"
            size="sm"
            variant="ghost"
            icon={<KeyRoundIcon className="size-3.5" />}
            onClick={() => setKeys(true)}
          />
        ) : null}
        <span className="flex-1" />
        <Button
          label={signedIn.size > 0 ? "Continue" : "Skip"}
          variant={signedIn.size > 0 ? "primary" : "ghost"}
          onClick={onNext}
        />
      </div>

      {chosen !== null && chosen.method.kind === "key" ? (
        <ModelKeyDialog
          provider={chosen.provider}
          method={chosen.method}
          holder={HOLDER}
          workspaceName="your workspace"
          onClose={() => setChosen(null)}
          onDone={done}
        />
      ) : null}
      {chosen !== null && chosen.method.kind === "subscription" ? (
        <ModelSignInFlowDialog
          provider={chosen.provider}
          method={chosen.method}
          holder={HOLDER}
          workspaceName="your workspace"
          onClose={() => setChosen(null)}
          onDone={done}
        />
      ) : null}
    </OnboardingPage>
  );
}

function useComputers(): ReadonlyArray<Machine> | undefined {
  const machines = useApiQuery("onboarding-machines", (signal) =>
    machinesApi.list(undefined, signal),
  );
  const { reload } = machines;
  // A computer pairs from elsewhere (the app starting, a command run in a terminal): ask again
  // every few seconds while the step is open, so it turns up here by itself.
  useEffect(() => {
    const timer = window.setInterval(() => void reload(), MACHINES_POLL_MS);
    return () => window.clearInterval(timer);
  }, [reload]);
  return machines.data?.machines.filter((machine) => machine.connector === "paired");
}

function ComputerRow({ machine }: { readonly machine: Machine }) {
  return (
    <OnboardingRow
      icon={
        machine.report?.platform === "darwin" || machine.report?.platform === "win32" ? (
          <LaptopIcon className="size-4" />
        ) : (
          <ServerIcon className="size-4" />
        )
      }
      title={machine.name}
      detail={machine.report ? platformLabel(machine.report.platform) : undefined}
      mono
      action={
        machine.online === false ? <Badge variant="neutral" label="Offline" /> : <Connected />
      }
    />
  );
}

function ConnectCommand() {
  const command = `curl -fsSL ${resolvePrimaryEnvironmentHttpUrl("/install.sh")} | sh`;
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-background py-1 pr-1 pl-3">
      <code
        aria-label="Command to connect a computer"
        className="min-w-0 flex-1 py-1 font-mono text-xs leading-relaxed break-all text-foreground"
      >
        {command}
      </code>
      <IconButton
        label={isCopied ? "Copied" : "Copy the command"}
        tooltip={isCopied ? "Copied" : "Copy the command"}
        size="sm"
        variant="ghost"
        icon={isCopied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
        onClick={() => copyToClipboard(command)}
      />
    </div>
  );
}

function ComputersStep({ onDone }: { readonly onDone: () => void }) {
  const desktop = inDesktopApp();
  const computers = useComputers();
  const [adding, setAdding] = useState(!desktop);
  const any = (computers?.length ?? 0) > 0;
  const waiting = (
    <div role="listitem" className="flex min-h-12 items-center gap-3 py-2 pr-2.5 pl-3.5">
      <Spinner size="sm" aria-hidden="true" />
      <span className="text-sm text-muted-foreground">
        {desktop && !any ? "Connecting this computer" : "Waiting for a computer"}
      </span>
    </div>
  );

  return (
    <OnboardingPage step={1} steps={STEPS}>
      <OnboardingHeading title={desktop ? "Your computers" : "Connect a computer"}>
        {desktop
          ? "Threads can work on this computer."
          : "Run this on a Mac or Linux machine, then open the link it prints."}
      </OnboardingHeading>
      <div className="mt-5 space-y-3">
        {!desktop ? <ConnectCommand /> : null}
        <OnboardingList label="Your computers">
          {(computers ?? []).map((machine) => (
            <ComputerRow key={machine.id} machine={machine} />
          ))}
          {computers === undefined || !any || adding ? waiting : null}
        </OnboardingList>
        {desktop ? (
          adding ? (
            <>
              <p className="pt-1 text-xs text-muted-foreground">
                On another Mac or Linux machine, run this and open the link it prints.
              </p>
              <ConnectCommand />
            </>
          ) : (
            <Button
              label="Add another computer"
              size="sm"
              variant="secondary"
              onClick={() => setAdding(true)}
            />
          )
        ) : null}
      </div>
      <div className="mt-5 flex items-center">
        <span className="flex-1" />
        <Button
          label={any ? "Done" : "Skip"}
          variant={any ? "primary" : "ghost"}
          onClick={onDone}
        />
      </div>
    </OnboardingPage>
  );
}
