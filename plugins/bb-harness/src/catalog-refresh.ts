export interface CatalogRefreshArgs {
  refresh: () => Promise<CatalogRefreshResult>;
  changed: () => void;
  log: (message: string, detail?: unknown) => void;
  everyMs: number;
}

export interface CatalogRefreshResult {
  changed: boolean;
  errors: ReadonlyMap<string, Error>;
}

export interface CatalogRefresh {
  request(): void;
  settled(): Promise<void>;
  dispose(): void;
}

export function createCatalogRefresh(args: CatalogRefreshArgs): CatalogRefresh {
  let running: Promise<void> | undefined;
  let again = false;
  let disposed = false;

  async function once(): Promise<void> {
    try {
      const result = await args.refresh();
      for (const [providerId, error] of result.errors) {
        args.log(`the model list of ${providerId} was not refreshed`, error);
      }
      if (result.changed && !disposed) {
        args.changed();
      }
    } catch (error) {
      args.log("the model lists were not refreshed", error);
    }
  }

  function request(): void {
    if (disposed) {
      return;
    }
    if (running !== undefined) {
      again = true;
      return;
    }
    running = once().finally(() => {
      running = undefined;
      if (again) {
        again = false;
        request();
      }
    });
  }

  const timer = setInterval(request, args.everyMs);
  timer.unref?.();
  request();

  return {
    request,
    settled: async () => {
      while (running !== undefined) {
        await running;
      }
    },
    dispose: () => {
      disposed = true;
      clearInterval(timer);
    },
  };
}
