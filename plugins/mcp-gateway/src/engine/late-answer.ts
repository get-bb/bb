export class LateAnswer {
  readonly #network = new AbortController();
  readonly #caller: AbortSignal;
  readonly #waitMs: number;
  readonly #abandon: (nonce: string) => void;
  readonly #onWithdrawn: () => void;
  readonly #nonces: string[] = [];
  #stopped = false;
  #finished = false;
  #reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  #downstream: ReadableStreamDefaultController<Uint8Array> | null = null;

  constructor(
    caller: AbortSignal,
    waitMs: number,
    abandon: (nonce: string) => void,
    onWithdrawn: () => void,
  ) {
    this.#caller = caller;
    this.#waitMs = waitMs;
    this.#abandon = abandon;
    this.#onWithdrawn = onWithdrawn;
    caller.addEventListener("abort", this.#stop, { once: true });
  }

  get signal(): AbortSignal {
    return this.#network.signal;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  stashed(nonce: string): void {
    this.#nonces.push(nonce);
  }

  watch(response: Response): Response {
    const { body } = response;
    if (body === null) {
      this.#finish();
      return response;
    }
    if (this.#stopped) {
      this.#drain(body.getReader());
      throw this.#reason();
    }
    const reader = body.getReader();
    this.#reader = reader;
    const detached = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#downstream = controller;
      },
      pull: async (controller) => {
        if (this.#stopped) return;
        let next: ReadableStreamReadResult<Uint8Array>;
        try {
          next = await reader.read();
        } catch (error) {
          if (!this.#stopped) {
            controller.error(error);
            this.#finish();
          }
          return;
        }
        if (this.#stopped) return;
        if (next.done) {
          controller.close();
          this.#finish();
          return;
        }
        controller.enqueue(next.value);
      },
      cancel: async (reason) => {
        if (this.#stopped) return;
        this.#finish();
        await reader.cancel(reason).catch(() => undefined);
      },
    });
    return new Response(detached, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  #reason(): Error {
    const { reason } = this.#caller;
    return reason instanceof Error
      ? reason
      : new DOMException("The call was cancelled.", "AbortError");
  }

  #finish(): void {
    if (this.#finished) return;
    this.#finished = true;
    if (!this.#stopped && this.#nonces.length === 0)
      this.#caller.removeEventListener("abort", this.#stop);
  }

  #drain(reader: ReadableStreamDefaultReader<Uint8Array>): void {
    this.#reader = reader;
    void (async () => {
      for (;;) {
        const next = await reader.read();
        if (next.done) return;
      }
    })().catch(() => undefined);
  }

  readonly #stop = (): void => {
    this.#stopped = true;
    for (const nonce of this.#nonces) this.#abandon(nonce);
    if (this.#finished) return;
    this.#onWithdrawn();
    const downstream = this.#downstream;
    this.#downstream = null;
    if (downstream !== null) downstream.error(this.#reason());
    if (this.#reader !== null) this.#drain(this.#reader);
    const timer = setTimeout(() => {
      this.#network.abort(this.#reason());
      void this.#reader?.cancel(this.#reason()).catch(() => undefined);
    }, this.#waitMs);
    timer.unref();
  };
}
