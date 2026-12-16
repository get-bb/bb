import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const provider = `import type { Implementation, ServiceClient } from "@get-bb/plugin";
import type { StorageKv } from "@get-bb/plugin/storage";
import type { Message } from "./services.js";

export function messageProvider(
  storage: Pick<ServiceClient<typeof StorageKv>, "get" | "set">,
  refresh: () => void,
): Implementation<typeof Message> {
  return {
    async current() {
      const saved = await storage.get("message");
      return typeof saved === "string" ? saved : "Hello from bb!";
    },
    async save(text) {
      await storage.set("message", text);
      refresh();
      return text;
    },
  };
}
`;

const server = `import { definePlugin } from "@get-bb/plugin/server";
import { Message, serverServices } from "./services.js";
import { messageProvider } from "./provider.js";

export default definePlugin({
  ...serverServices,
  apply(ctx) {
    const owner = ctx.provide(Message, messageProvider(ctx.storageKv, () => {
      owner.refresh("current");
    }));
  },
});
`;

const providerTest = `import { test } from "node:test";
import assert from "node:assert/strict";
import { testProvider } from "@get-bb/plugin/testing";
import { Message } from "./build/services.js";
import { messageProvider } from "./build/provider.js";

test("writes once before refresh and rejects invalid messages", async () => {
  const calls = [];
  const data = new Map();
  const storage = {
    async get(key) { return data.get(key); },
    async set(key, value) {
      assert.equal(key, "message");
      data.set(key, value);
      calls.push("write");
    },
  };
  const implementation = messageProvider(storage, () => calls.push("refresh"));
  const client = testProvider(Message, implementation, {
    userId: "test-owner",
    signal: new AbortController().signal,
  });
  assert.equal(await client.current(), "Hello from bb!");
  await assert.rejects(client.save(""), /Invalid service input/);
  assert.deepEqual(calls, []);
  assert.equal(await client.save("New message"), "New message");
  assert.deepEqual(calls, ["write", "refresh"]);
  assert.equal(await client.current(), "New message");
});
`;

const app = `import { useState } from "react";
import { definePlugin, useObserve, useService } from "@get-bb/plugin/app";
import { Message, appServices } from "./services.js";

function MessageEditor() {
  const message = useService(Message);
  const current = useObserve(message.current());
  const [draft, edit] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setSaving(true);
    setError("");
    try {
      await message.save(draft.trim());
      edit("");
    } catch {
      setError("Could not confirm the save. Check the current message before retrying.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-2">
      <p aria-live="polite">
        {current.status === "ready" ? current.data :
          current.status === "error" ? "Message unavailable" : "Loading message…"}
      </p>
      <form className="flex gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (!saving && draft.trim()) void save();
      }}>
        <input className="min-w-0 flex-1 rounded border px-2 py-1"
          aria-label="New message" placeholder="New message"
          value={draft} disabled={saving} maxLength={120}
          onChange={(event) => edit(event.currentTarget.value)} />
        <button className="rounded border px-3 py-1 disabled:opacity-50"
          disabled={saving || !draft.trim()}>{saving ? "Saving…" : "Save"}</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export default definePlugin({
  ...appServices,
  apply(ctx) {
    ctx.settingsView.section.add({ id: "message", component: MessageEditor });
  },
});
`;

const declarations = `import { writeFile } from "node:fs/promises";
import { describeServices } from "@get-bb/plugin";
import { appServices, serverServices } from "./build/services.js";

const services = {
  server: describeServices(serverServices),
  app: describeServices(appServices),
};
await writeFile("services.json", JSON.stringify(services, null, 2) + "\\n");
`;

export function messageContractId(pluginId: string) {
  if (
    !/^[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*$/u.test(pluginId) ||
    pluginId.length > 120
  )
    throw Error(
      "For --services use up to 120 lowercase letters, digits and single hyphens. Start each part with a letter.",
    );
  return "example/" + pluginId;
}

export async function writeServiceStarter(
  targetDir: string,
  packageName: string,
  name: string,
  engine: string,
  contractId: string,
) {
  const pkg = {
    name: packageName,
    version: "0.1.0",
    private: true,
    type: "module",
    engines: { bb: engine },
    bb: {
      name,
      description: "Edit a shared message in plugin settings or from the CLI.",
      branding: { icon: "MessageSquare" },
      server: "./server.ts",
      app: "./app.tsx",
    },
    scripts: {
      declarations: "tsc -p . && node declarations.mjs",
      test: "tsc -p . && node --test provider.test.mjs",
      build: "npm run declarations && bb plugin build --services",
    },
    dependencies: { "@get-bb/plugin": "0.0.0-next.0", valibot: "^1.6.0" },
    peerDependencies: { react: "^19.0.0" },
    devDependencies: {
      react: "^19.0.0",
      "@types/react": "^19.0.0",
      typescript: "^6.0.0",
    },
  };
  const config = {
    compilerOptions: {
      strict: true,
      target: "ES2022",
      module: "NodeNext",
      outDir: "build",
      noEmitOnError: true,
      types: [],
      jsx: "react-jsx",
    },
    include: ["*.ts", "*.tsx"],
  };
  const services = `import { defineService, method, state } from "@get-bb/plugin";
import { SettingsView } from "@get-bb/plugin/settings-view";
import { StorageKv } from "@get-bb/plugin/storage";
import * as v from "valibot";

export const Message = defineService(
  "${contractId}",
  {
    current: state({ user: true, output: v.string() }),
    save: method({
      user: true,
      input: v.pipe(v.string(), v.minLength(1), v.maxLength(120)),
      output: v.string(),
    }),
  },
  { version: "1.0.0" },
);

export const serverServices = { inject: [StorageKv], provides: [Message] } as const;
export const appServices = { inject: [SettingsView, Message] } as const;
`;
  const readme = `# ${name}

Private services preview. Use a matching bb build and the trusted local
@get-bb/plugin 0.0.0-next.0 tarball. Nothing here requires publishing.
Only run the scripts after reviewing the source.

    npm install --include=dev /path/to/get-bb-plugin-0.0.0-next.0.tgz
    npm test
    npm run build
    bb plugin install ./.bb-preview/package
    bb plugin graph
    bb plugin call ${contractId} current
    bb plugin call ${contractId} save --input '"A new message"'

The offline test calls the same provider with an in-memory store. It
checks that invalid input does not write, that a save writes once before
refresh, and that the next read sees the edit. It is not an install test.

Open this plugin's settings and compare the value. Save another message
there and read it back with the CLI. The server stores it in plugin KV;
the app subscribes to current. Only members with user: true appear in
the user call surface. A failed save may have run; read before retrying.

Build runs the TypeScript compiler and declarations.mjs to serialize
services.json. The CLI stamps the server and app bundles from that data.
Install the generated package, not this source directory. Keep a copy of
the last good package before rebuilding; run bb plugin reload after a
successful rebuild. Restore the saved package and reload to roll back.
Changing providers does not transfer data. Neither bb plugin dev nor
bb plugin types manages this private generation.
`;
  for (const [path, content] of Object.entries({
    "package.json": JSON.stringify(pkg, null, 2) + "\n",
    "tsconfig.json": JSON.stringify(config, null, 2) + "\n",
    "services.ts": services,
    "server.ts": server,
    "provider.ts": provider,
    "provider.test.mjs": providerTest,
    "app.tsx": app,
    "declarations.mjs": declarations,
    "README.md": readme,
    ".gitignore": ".bb-preview/\nbuild/\ndist/\nnode_modules/\nservices.json\n",
  }))
    await writeFile(join(targetDir, path), content);
}
