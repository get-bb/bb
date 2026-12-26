import { encodeFrame, MAX_CHUNK_BYTES } from "@bb/tunnel-contract";

export async function sendRequestBody(
  socket: WebSocket,
  streamId: number,
  body: ReadableStream<Uint8Array>,
): Promise<void> {
  const reader = body.getReader();
  let parts: Uint8Array[] = [];
  let bufferedBytes = 0;
  const flush = (): void => {
    const chunk = new Uint8Array(bufferedBytes);
    let offset = 0;
    for (const part of parts) {
      chunk.set(part, offset);
      offset += part.length;
    }
    parts = [];
    bufferedBytes = 0;
    socket.send(encodeFrame({ type: "body-chunk", streamId, data: chunk }));
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let offset = 0;
      while (offset < value.length) {
        const length = Math.min(
          value.length - offset,
          MAX_CHUNK_BYTES - bufferedBytes,
        );
        parts.push(value.subarray(offset, offset + length));
        bufferedBytes += length;
        offset += length;
        if (bufferedBytes === MAX_CHUNK_BYTES) flush();
      }
    }
    if (bufferedBytes > 0) flush();
    socket.send(encodeFrame({ type: "body-end", streamId }));
  } catch (error) {
    void reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
