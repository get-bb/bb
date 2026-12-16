import type { ComponentType } from "react";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk";
import { useMemo } from "react";
import type { PluginFileOpenerProps } from "@get-bb/plugin-sdk";
import type { Contribution } from "@bb/plugin-runtime";
import {
  CodeRenderers,
  DiffRenderers,
  FenceRenderers,
  FileOpeners,
  readFile,
  readFence,
  readRenderer,
  type CodeProps,
  type DiffProps,
  type FenceProps,
  type FileProps,
} from "@get-bb/plugin/app-renderers";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "./plugin-app-definition";

export const renderContracts = [
  FileOpeners,
  CodeRenderers,
  DiffRenderers,
  FenceRenderers,
];
export const renderOwners = {
  file: FileOpeners.id,
  code: CodeRenderers.id,
  diff: DiffRenderers.id,
  fence: FenceRenderers.id,
};
type Renderer = keyof typeof renderOwners;
export function isRenderer(name: string): name is Renderer {
  return Object.hasOwn(renderOwners, name);
}
export function claims(
  _id: string,
  name: string,
  key: string,
  options: unknown,
) {
  if (name === "fence")
    return readFence(options).languages.map(
      (language) => "language:" + language,
    );
  if (name === "section" || name === "panel") return ["settings:" + key];
  return [];
}
function useFileRenderer(
  {
    path,
    source,
    Original,
    experimental_lineRange: range,
  }: PluginFileOpenerProps,
  File: ComponentType<FileProps>,
) {
  const {
    kind,
    projectId,
    threadId,
    environmentId,
    experimental_hostId: hostId,
  } = source;
  const lineRange = useMemo(
    () =>
      range
        ? {
            startLineNumber: range.startLineNumber,
            endLineNumber: range.endLineNumber,
          }
        : null,
    [range],
  );
  return (
    <File
      path={path}
      source={{
        kind,
        projectId,
        threadId,
        environmentId,
        ...(hostId === undefined ? {} : { hostId }),
      }}
      lineRange={lineRange}
      Original={Original}
    />
  );
}
function contents({ path, content }: { path: string; content: string }) {
  return { path, content };
}
export function registerRenderer(
  app: PluginAppBuilder,
  name: Renderer,
  {
    id,
    options,
    component,
  }: Pick<Contribution, "id" | "options" | "component">,
) {
  const { slots } = app;
  switch (name) {
    case "code": {
      const Code = component as ComponentType<CodeProps>;
      slots.experimental_sourceCodeRenderer({
        id,
        ...readRenderer(options),
        component: ({
          content,
          path,
          overflow,
          highlightedLines,
          Original,
        }) => (
          <Code
            content={content}
            path={path}
            overflow={overflow}
            highlightedLines={
              highlightedLines
                ? { start: highlightedLines.start, end: highlightedLines.end }
                : null
            }
            Original={Original}
          />
        ),
      });
      return;
    }
    case "diff": {
      const Diff = component as ComponentType<DiffProps>;
      slots.experimental_diffRenderer({
        id,
        ...readRenderer(options),
        component: ({
          patch,
          path,
          view,
          overflow,
          showLineNumbers,
          experimental_fullFileContents: files,
          Original,
        }) => (
          <Diff
            patch={patch}
            path={path}
            view={view}
            overflow={overflow}
            showLineNumbers={showLineNumbers}
            fullFileContents={
              files
                ? { old: contents(files.old), new: contents(files.new) }
                : null
            }
            Original={Original}
          />
        ),
      });
      return;
    }
    case "fence": {
      const Fence = component as ComponentType<FenceProps>;
      slots.experimental_codeFenceRenderer({
        id,
        ...readFence(options),
        component: ({ code, language, status, index, message, Original }) => {
          const { id, threadId, turnId, projectId } = message;
          return (
            <Fence
              code={code}
              language={language}
              status={status}
              index={index}
              message={{ id, threadId, turnId, projectId }}
              Original={Original}
            />
          );
        },
      });
      return;
    }
    case "file": {
      const { title, extensions, filenames } = readFile(options);
      const File = component as ComponentType<FileProps>;
      slots.fileOpener({
        id,
        title,
        extensions,
        experimental_filenames: filenames,
        component: function FileRenderer(props) {
          return useFileRenderer(props, File);
        },
      });
    }
  }
}
export function renderOptions(name: Renderer, id: string, value: unknown) {
  const options =
    name === "file"
      ? readFile(value)
      : name === "fence"
        ? readFence(value)
        : readRenderer(value);
  collectPluginAppRegistrations(
    definePluginApp((app) =>
      registerRenderer(app, name, { id, options, component: () => null }),
    ),
  );
  return options;
}
