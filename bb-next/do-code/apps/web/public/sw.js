// do-code: the service worker. It shows the notifications the server pushes and opens the
// thread one is about. It answers no requests: nothing of the app is kept for use offline,
// and no page is ever served from here.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** A thread's id as the server makes them, and nothing else: it is put into an address. */
const threadIdOf = (value) =>
  typeof value === "string" && /^[\w-]{1,100}$/.test(value) ? value : null;

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data?.json() ?? {};
  } catch {
    // Not what the server sends. Something is shown all the same: a browser that is woken for
    // a push and shows nothing stops delivering them.
  }
  const threadId = threadIdOf(message.threadId);
  event.waitUntil(
    self.registration.showNotification(typeof message.title === "string" ? message.title : "Do Code", {
      body: typeof message.body === "string" ? message.body : "",
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      // One notification a thread: a later one takes the earlier one's place, and is
      // announced again.
      ...(threadId === null ? {} : { tag: `thread:${threadId}`, renotify: true }),
      data: { threadId },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const threadId = threadIdOf(event.notification.data?.threadId);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Of several, the one being looked at.
      const open = windows.find((client) => client.focused) ?? windows[0];
      // Only ever a page of this app. With none open, the app is opened at the thread.
      if (open === undefined) {
        return self.clients.openWindow(threadId === null ? "/" : `/${threadId}`);
      }
      // The app is open somewhere. It is brought forward and asked to go to the thread itself,
      // which keeps what it has loaded.
      if (threadId !== null) open.postMessage({ type: "do-code-open-thread", threadId });
      return open.focus();
    })(),
  );
});

// A push service may replace a subscription with a new one. The server is told, so that
// notifications keep arriving without the app having to be opened first.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      const options = old?.options ?? { userVisibleOnly: true };
      const fresh = event.newSubscription ?? (await self.registration.pushManager.subscribe(options));
      const send = (path, body) =>
        fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      await send("/api/v1/push/devices", { subscription: fresh.toJSON() });
      if (old && old.endpoint !== fresh.endpoint) {
        await send("/api/v1/push/devices/forget", { endpoint: old.endpoint });
      }
    })(),
  );
});
