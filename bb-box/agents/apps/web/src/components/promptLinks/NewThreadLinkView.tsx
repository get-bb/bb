import { scopeThreadRef } from "~/model/environment";
import type { EnvironmentProject } from "~/model/state/shell";
import {
  type NewThreadLink,
  type PromptLinkRepository,
  promptLinkPullRequestUrl,
} from "@bb-box/agents-shared/promptLinks";
import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { threadOfPullRequest } from "../../pullRequests";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useThreadShells } from "~/state/entities";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useServerKnown } from "~/state/environments";
import { modelCatalogAtom } from "~/state/appSettings";
import { promptLinkModelOf } from "~/models";
import { allReachableShellsLiveAtom } from "~/state/shell";

import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { ShellMain } from "../shell/ShellMain";
import { placeLinkedPrompt } from "./linkedPrompt";

type LinkState =
  | { readonly status: "opening" }
  | { readonly status: "opened" }
  | {
      readonly status: "failed";
      readonly message: string;
      readonly title?: string;
    }
  | {
      readonly status: "missing-repository";
      readonly repository: PromptLinkRepository;
    };

type LinkLaunch =
  | {
      readonly kind: "thread";
      readonly thread: ReturnType<typeof useThreadShells>[number];
    }
  | { readonly kind: "draft"; readonly project: EnvironmentProject }
  | { readonly kind: "scratch" }
  | { readonly kind: "settled" };

const openedLinkKeys = new Set<string>();

export function NewThreadLinkView({ link }: { readonly link: NewThreadLink }) {
  const locationKey = useLocation({
    select: (location) => location.state.__TSR_key ?? "",
  });
  const navigate = useNavigate();
  const ready = useAtomValue(allReachableShellsLiveAtom);
  const threads = useThreadShells();
  const serverKnown = useServerKnown();
  const handleNewThread = useNewThreadHandler();
  const { canStartScratch, openScratchProject } = useScratchProject();
  const [state, setState] = useState<LinkState>(() =>
    openedLinkKeys.has(locationKey)
      ? { status: "opened" }
      : { status: "opening" },
  );
  const [started, setStarted] = useState(false);
  const [launch, setLaunch] = useState<LinkLaunch | null>(null);
  const launchedRef = useRef<LinkLaunch | null>(null);

  const openDraft = async (
    project: EnvironmentProject,
    extraPrompt?: string,
  ) => {
    const opened = await handleNewThread({
      replace: true,
    }).catch(() => null);
    if (opened === null) {
      setState({
        status: "failed",
        message: "Agents could not open a new thread.",
      });
      return;
    }
    setState({ status: "opened" });
    const notes: Array<string> = [];
    if (link.kind === "new" && link.provider !== null) {
      const resolved = promptLinkModelOf(
        appAtomRegistry.get(modelCatalogAtom),
        {
          provider: link.provider,
          model: link.model,
        },
      );
      if (resolved !== null) {
        useComposerDraftStore
          .getState()
          .setModel(opened.draftId, resolved.model, {
            explicit: true,
            replaceThinking: true,
          });
      }
      if (resolved === null || !resolved.exact) {
        notes.push(
          resolved === null
            ? `The link asked for ${link.provider}, which is not set up here, so your default model is used.`
            : `The link asked for ${link.model}, which ${link.provider} does not offer here, so its default model is used.`,
        );
      }
    }
    const text = [link.prompt?.text, extraPrompt].filter(Boolean).join("\n\n");
    if (text.length === 0) return;
    placeLinkedPrompt(
      opened.draftId,
      { text, hiddenCharacters: link.prompt?.hiddenCharacters ?? 0 },
      notes,
    );
  };

  const openScratchDraft = async () => {
    const project = canStartScratch(threads.length > 0 || serverKnown)
      ? await openScratchProject()
      : null;
    if (project === null) {
      setState({
        status: "failed",
        message:
          "None of your machines can start a thread without a project right now.",
      });
      return;
    }
    await openDraft(
      project,
      link.kind === "pull-request"
        ? promptLinkPullRequestUrl(link.pullRequest)
        : undefined,
    );
  };

  const openWithoutProject = () => {
    setState({ status: "opening" });
    void openScratchDraft();
  };

  // No machine tracks clones, so a link cannot start one.
  const cloneRepository = (_repository: PromptLinkRepository) => {
    setState({
      status: "failed",
      message:
        "This machine cannot clone from a link. Clone the repository from the command palette.",
    });
  };

  if (ready && state.status === "opening" && !started) {
    setStarted(true);
    const pullRequestThread =
      link.kind === "pull-request"
        ? threadOfPullRequest(threads, link.pullRequest)
        : undefined;
    const repository = link.kind === "new" ? link.repository : link.pullRequest;
    // agents: the server's one workspace is no repository's checkout, so a link that names a
    // repository finds none.
    if (pullRequestThread !== undefined) {
      setState({ status: "opened" });
      setLaunch({ kind: "thread", thread: pullRequestThread });
    } else if (repository === null) {
      setLaunch({ kind: "scratch" });
    } else {
      setState({ status: "missing-repository", repository });
      setLaunch({ kind: "settled" });
    }
  }

  const runLaunch = useEffectEvent((next: LinkLaunch) => {
    openedLinkKeys.add(locationKey);
    switch (next.kind) {
      case "thread": {
        const threadRef = scopeThreadRef(next.thread.id);
        if (link.prompt !== null) placeLinkedPrompt(threadRef, link.prompt);
        void navigate({
          to: "/$threadId",
          params: { threadId: next.thread.id },
          replace: true,
        });
        return;
      }
      case "scratch":
        void openScratchDraft();
        return;
      case "draft":
        void openDraft(next.project);
        return;
      case "settled":
    }
  });

  useEffect(() => {
    // Strict Mode replays effects; each launch opens at most once.
    if (launch === null || launchedRef.current === launch) return;
    launchedRef.current = launch;
    runLaunch(launch);
  }, [launch]);

  switch (state.status) {
    case "opening":
      return <LinkPage title="Opening the link..." />;
    case "opened":
      return (
        <LinkPage title="This link is open">
          <Button
            label="Open it again"
            variant="secondary"
            onClick={() => {
              openedLinkKeys.delete(locationKey);
              setStarted(false);
              setState({ status: "opening" });
            }}
          />
        </LinkPage>
      );
    case "failed":
      return (
        <LinkPage
          title={state.title ?? "Could not open the link"}
          description={state.message}
        />
      );
    case "missing-repository": {
      const name = `${state.repository.owner}/${state.repository.name}`;
      return (
        <LinkPage
          title={`You don't have ${name}`}
          description="Clone it to work on it here, or start without a project."
        >
          <Button
            label={`Clone ${name}`}
            variant="primary"
            onClick={() => cloneRepository(state.repository)}
          />
          <Button
            label="Use without project"
            variant="secondary"
            onClick={openWithoutProject}
          />
        </LinkPage>
      );
    }
  }
}

function LinkPage({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly children?: ReactNode;
}) {
  return (
    <ShellMain className="items-center justify-center px-8">
      <EmptyState
        headingLevel={1}
        title={title}
        {...(description ? { description } : {})}
        {...(children ? { actions: children } : {})}
      />
    </ShellMain>
  );
}
