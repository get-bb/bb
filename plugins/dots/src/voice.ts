import type { VoiceRequest } from "../contract";

export type SignalCall = (
  input: VoiceRequest,
) => Promise<{ answer?: string; error?: string }>;
export type Phase =
  | "Requesting mic"
  | "Connecting"
  | "Connected"
  | "Reconnecting";
export function dial(
  thread: string,
  signal: SignalCall,
  update: (phase: Phase) => void,
  ended: (error?: string) => void,
) {
  let done = false,
    requested = false,
    attached = false,
    muted = false;
  let pc: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let mic: MediaStreamTrack | undefined;
  let output: HTMLAudioElement | undefined;
  let ping: number | undefined,
    timeout: number | undefined,
    lease: number | undefined;
  let handle = "";
  const lost = "The Dot call disconnected.";
  function stopRemote() {
    void signal({ thread, handle, action: "stop" }).catch(() => {});
  }
  function finish(error?: string) {
    if (done) return;
    done = true;
    window.clearInterval(ping);
    window.clearTimeout(timeout);
    window.clearTimeout(lease);
    window.removeEventListener("pagehide", leave);
    mic?.stop();
    if (channel?.readyState === "open") {
      try {
        channel.send(
          JSON.stringify({
            type: "application.event",
            event: { type: "application.call.user_hangup" },
          }),
        );
      } catch {}
    }
    channel?.close();
    pc?.close();
    if (output) {
      output.pause();
      output.srcObject = null;
    }
    if (requested) stopRemote();
    ended(error);
  }
  function leave() {
    finish();
  }
  function progress() {
    if (!pc || done) return;
    if (pc.connectionState === "failed" || pc.connectionState === "closed")
      return finish(lost);
    if (!attached) return;
    if (pc.connectionState === "connected" && channel?.readyState === "open") {
      window.clearTimeout(timeout);
      update("Connected");
    } else if (pc.connectionState === "disconnected") {
      update("Reconnecting");
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => finish(lost), 10000);
    }
  }
  function renew() {
    window.clearTimeout(lease);
    lease = window.setTimeout(() => finish(lost), 30000);
  }
  async function connect() {
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof RTCPeerConnection === "undefined" ||
      !window.crypto?.randomUUID
    )
      return finish(
        "Calling needs HTTPS and a browser with WebRTC and microphone access.",
      );
    handle = window.crypto.randomUUID();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: false,
    });
    if (done) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    mic = stream.getAudioTracks()[0];
    if (!mic) return finish("No microphone found.");
    mic.enabled = !muted;
    mic.onended = () => finish("Microphone disconnected.");
    update("Connecting");
    timeout = window.setTimeout(
      () => finish("The Dot did not connect in time."),
      40000,
    );
    pc = new RTCPeerConnection();
    pc.onconnectionstatechange = progress;
    pc.ontrack = ({ track }) => {
      if (done || track.kind !== "audio") return;
      track.onended = () => finish();
      output ??= new Audio();
      output.srcObject = new MediaStream([track]);
      void output
        .play()
        .catch(() => finish("Allow audio playback for bb and call again."));
    };
    channel = pc.createDataChannel("oai-events");
    channel.onopen = progress;
    channel.onclose = () => finish();
    channel.onerror = () => finish(lost);
    channel.onmessage = ({ data }) => {
      if (typeof data !== "string" || data.length > 65536) return;
      try {
        const event = JSON.parse(data);
        if (event?.type === "session.closed") finish();
        if (
          event?.type === "error" ||
          (event?.type === "application.event" &&
            event.event?.type === "application.bem.error")
        )
          finish("ChatGPT ended the call with an error.");
      } catch {}
    };
    pc.addTransceiver(mic, { direction: "sendrecv" });
    const offer = await pc.createOffer();
    if (done || !offer.sdp) return finish("Failed to prepare the microphone.");
    await pc.setLocalDescription(offer);
    if (done) return;
    requested = true;
    const result = await signal({
      action: "start",
      thread,
      handle,
      offer: offer.sdp,
    });
    if (done) {
      if (result.answer) stopRemote();
      return;
    }
    if (!result.answer)
      return finish(result.error ?? "No voice connection returned.");
    await pc.setRemoteDescription({ type: "answer", sdp: result.answer });
    if (done) return;
    const reply = await signal({ action: "attach", thread, handle });
    if (done) return;
    if (reply.error) return finish(reply.error);
    attached = true;
    progress();
    if (done) return;
    renew();
    let busy = false;
    ping = window.setInterval(() => {
      if (busy || done) return;
      busy = true;
      void signal({ action: "keep", thread, handle })
        .then((r) => {
          if (!done) {
            if (r.error) finish(r.error);
            else renew();
          }
        })
        .catch(() => finish(lost))
        .finally(() => {
          busy = false;
        });
    }, 10000);
  }
  window.addEventListener("pagehide", leave);
  void connect().catch((e) =>
    finish(
      !mic &&
        (e instanceof DOMException || e instanceof Error) &&
        e.name === "NotAllowedError"
        ? "Allow microphone access for bb in your browser, then call again."
        : !mic
          ? "Could not open your microphone. Check your input device."
          : "Could not connect to Dot voice. Check your connection and try again.",
    ),
  );
  return {
    leave,
    mute(value: boolean) {
      muted = value;
      if (mic) mic.enabled = !muted;
    },
  };
}
