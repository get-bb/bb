import type { ServerTargetStore } from "./server-target.js";

export interface LoadLocalServerPageArgs {
  isSelected(): boolean;
  loadUrl(): Promise<void>;
  signIn(): Promise<void>;
}

export interface ShowLocalServerViewArgs {
  isSelected(): boolean;
  logSkipped(): void;
  show(): Promise<void>;
}

export interface SharedStart<Args, Result> {
  pending(): Promise<Result> | null;
  start(args: Args): Promise<Result>;
}

export function createSharedStart<Args, Result>(
  run: (args: Args) => Promise<Result>,
): SharedStart<Args, Result> {
  let pending: Promise<Result> | null = null;
  return {
    pending: () => pending,
    start(args) {
      pending ??= run(args).finally(() => {
        pending = null;
      });
      return pending;
    },
  };
}

export function isLocalServerSelected(
  store: Pick<ServerTargetStore, "getTarget"> | null,
): boolean {
  return store === null || store.getTarget().kind === "builtin";
}

export async function loadLocalServerPage(
  args: LoadLocalServerPageArgs,
): Promise<boolean> {
  await args.signIn();
  if (!args.isSelected()) {
    return false;
  }
  try {
    await args.loadUrl();
  } catch (error) {
    if (!args.isSelected()) {
      return false;
    }
    throw error;
  }
  return args.isSelected();
}

export async function showLocalServerView(
  args: ShowLocalServerViewArgs,
): Promise<void> {
  if (!args.isSelected()) {
    args.logSkipped();
    return;
  }
  await args.show();
}
