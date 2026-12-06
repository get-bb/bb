import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadCliConfig } from "../src/cli.js";
import { loadCommonConfig } from "../src/common.js";
import { loadDatabaseConfig } from "../src/database.js";
import { loadHostDaemonConnectionConfig } from "../src/host-daemon.js";
import {
  parsePortValue,
  resolvePortFromEnv,
  resolveRuntimeDataDir,
} from "../src/runtime.js";
import { loadServerPortConfig } from "../src/server-port.js";
import { loadServerConfig } from "../src/server.js";
import { loadViteDevConfig } from "../src/vite-dev.js";

function createServerRuntimeEnv(
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    BB_DATA_DIR: "/tmp/bb-data",
    BB_HOST_DAEMON_PORT: "5555",
    BB_SERVER_PORT: "4444",
    NODE_ENV: "development",
    ...overrides,
  };
}

function createHostDaemonRuntimeEnv(
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    BB_HOST_DAEMON_PORT: "5555",
    BB_SERVER_URL: "http://localhost:4444",
    NODE_ENV: "development",
    ...overrides,
  };
}

describe("common config", () => {
  it("requires repoRoot or BB_DATA_DIR for development data dir resolution", () => {
    expect(() =>
      loadCommonConfig({
        env: {
          NODE_ENV: "development",
        },
        homeDir: "/Users/tester",
      }),
    ).toThrow("repoRoot is required to resolve development BB_DATA_DIR");
  });

  it("resolves development defaults from the checkout instance", () => {
    const homeDir = "/Users/tester";
    const repoRoot = "/Users/tester/src/bb";

    expect(
      loadCommonConfig({
        env: {
          NODE_ENV: "development",
        },
        homeDir,
        repoRoot,
      }).BB_DATA_DIR,
    ).toBe(path.normalize("/Users/tester/.bb-dev/src-bb-9039de53a76a"));
  });
});

describe("data-dir helpers", () => {
  it("keeps the legacy fallback label for degenerate checkout labels", () => {
    expect(
      resolveRuntimeDataDir({
        env: {},
        homeDir: "/Users/tester",
        mode: "dev",
        repoRoot: "/Users/tester/---",
      }),
    ).toBe(path.normalize("/Users/tester/.bb-dev/worktree-41987f975862"));
  });
});

describe("port helpers", () => {
  it("rejects malformed or out-of-range port values", () => {
    for (const rawPort of [
      "",
      " ",
      "0",
      "-1",
      "65536",
      "70000",
      "abc",
      "08",
      "4444.0",
      " 4444",
      "4444 ",
    ]) {
      expect(() =>
        parsePortValue({
          name: "BB_SERVER_PORT",
          rawPort,
        }),
      ).toThrow("BB_SERVER_PORT must be a valid TCP port");
    }
  });

  it("uses the default port only when the env var is unset", () => {
    expect(
      resolvePortFromEnv({
        defaultPort: 4444,
        env: {},
        name: "BB_SERVER_PORT",
      }),
    ).toBe(4444);

    expect(() =>
      resolvePortFromEnv({
        defaultPort: 4444,
        env: {
          BB_SERVER_PORT: "",
        },
        name: "BB_SERVER_PORT",
      }),
    ).toThrow("BB_SERVER_PORT must be a valid TCP port");
  });

  it("rejects whitespace-padded port env values through every port loader path", () => {
    expect(() =>
      loadServerPortConfig({
        env: {
          BB_SERVER_PORT: " 4444",
          NODE_ENV: "development",
        },
      }),
    ).toThrow("BB_SERVER_PORT must be a valid TCP port");

    expect(() =>
      resolvePortFromEnv({
        defaultPort: 4444,
        env: {
          BB_SERVER_PORT: " 4444",
        },
        name: "BB_SERVER_PORT",
      }),
    ).toThrow("BB_SERVER_PORT must be a valid TCP port");

    expect(() =>
      loadCliConfig({
        env: createHostDaemonRuntimeEnv({
          BB_HOST_DAEMON_PORT: " 5555",
        }),
      }),
    ).toThrow("BB_HOST_DAEMON_PORT must be a valid TCP port");
  });
});

describe("consumer-specific config", () => {
  it("defaults the server bind host to loopback", () => {
    const serverConfig = loadServerConfig({
      env: createServerRuntimeEnv({
        BB_SERVER_BIND_HOST: undefined,
      }),
    });

    expect(serverConfig.BB_SERVER_BIND_HOST).toBe("127.0.0.1");
  });

  it("rejects an unsupported server bind host", () => {
    expect(() =>
      loadServerConfig({
        env: createServerRuntimeEnv({
          BB_SERVER_BIND_HOST: "localhost",
        }),
      }),
    ).toThrow(/BB_SERVER_BIND_HOST/u);
  });

  it("lets tooling read the server port without validating unrelated server env", () => {
    const serverPortConfig = loadServerPortConfig({
      env: {
        BB_EXTERNAL_URL: "not-a-url",
        BB_SERVER_PORT: "4444",
        NODE_ENV: "development",
      },
    });

    expect(serverPortConfig.BB_SERVER_PORT).toBe(4444);
  });

  it("validates server port env at loader call time", () => {
    expect(() =>
      loadServerPortConfig({
        env: {
          NODE_ENV: "development",
        },
      }),
    ).toThrow(/BB_SERVER_PORT/u);
  });

  it("derives the database path from data dir without validating unrelated server env", () => {
    const databaseConfig = loadDatabaseConfig({
      env: {
        BB_DATA_DIR: "/tmp/bb-data",
        BB_EXTERNAL_URL: "not-a-url",
        NODE_ENV: "development",
      },
    });

    expect(databaseConfig.databasePath).toBe(
      path.resolve("/tmp/bb-data/bb.db"),
    );
  });

  it("requires a valid server URL for the daemon and CLI", () => {
    const env = createHostDaemonRuntimeEnv({
      BB_SERVER_URL: "http://localhost:9999",
    });
    const hostDaemonConfig = loadHostDaemonConnectionConfig({ env });
    const cliConfig = loadCliConfig({ env });

    expect(hostDaemonConfig.BB_SERVER_URL).toBe("http://localhost:9999");
    expect(cliConfig.BB_SERVER_URL).toBe("http://localhost:9999");

    expect(() =>
      loadCliConfig({
        env: createHostDaemonRuntimeEnv({
          BB_SERVER_URL: "not-a-url",
        }),
      }),
    ).toThrow(/BB_SERVER_URL/u);
  });

  it("normalizes server URL whitespace consistently for the daemon and CLI", () => {
    const env = createHostDaemonRuntimeEnv({
      BB_SERVER_URL: " http://localhost:9999 ",
    });
    const hostDaemonConfig = loadHostDaemonConnectionConfig({ env });
    const cliConfig = loadCliConfig({ env });

    expect(hostDaemonConfig.BB_SERVER_URL).toBe("http://localhost:9999");
    expect(cliConfig.BB_SERVER_URL).toBe("http://localhost:9999");

    expect(() =>
      loadCliConfig({
        env: createHostDaemonRuntimeEnv({
          BB_SERVER_URL: "   ",
        }),
      }),
    ).toThrow("BB_SERVER_URL must not be empty");
  });

  it("validates host-daemon connection config without requiring data dir", () => {
    const hostDaemonConfig = loadHostDaemonConnectionConfig({
      env: {
        BB_HOST_DAEMON_PORT: "3999",
        BB_SERVER_URL: "http://localhost:9999",
        NODE_ENV: "development",
      },
    });

    expect(hostDaemonConfig.BB_SERVER_URL).toBe("http://localhost:9999");
    expect(hostDaemonConfig.BB_HOST_DAEMON_PORT).toBe(3999);
  });

  it("lets explicit CLI env overrides win over NODE_ENV-selected defaults", () => {
    const cliConfig = loadCliConfig({
      env: {
        BB_HOST_DAEMON_PORT: "3999",
        BB_SERVER_URL: "http://localhost:9999",
        NODE_ENV: "development",
      },
    });

    expect(cliConfig.BB_SERVER_URL).toBe("http://localhost:9999");
    expect(cliConfig.BB_HOST_DAEMON_PORT).toBe(3999);
  });

  it("validates app and external URLs independently", () => {
    const serverConfig = loadServerConfig({
      env: createServerRuntimeEnv({
        BB_APP_URL: "https://app.example.test",
        BB_EXTERNAL_URL: "https://external.example.test",
        NODE_ENV: "production",
      }),
    });

    expect(serverConfig.BB_APP_URL).toBe("https://app.example.test");
    expect(serverConfig.BB_EXTERNAL_URL).toBe("https://external.example.test");

    expect(() =>
      loadServerConfig({
        env: createServerRuntimeEnv({
          BB_APP_URL: "not-a-url",
          NODE_ENV: "production",
        }),
      }),
    ).toThrow(/BB_APP_URL/u);

    expect(() =>
      loadServerConfig({
        env: createServerRuntimeEnv({
          BB_APP_URL: "https://app.example.test",
          BB_EXTERNAL_URL: "not-a-url",
          NODE_ENV: "production",
        }),
      }),
    ).toThrow(/BB_EXTERNAL_URL/u);
  });

  it("requires the app dev port for Vite dev config", () => {
    expect(() =>
      loadViteDevConfig({
        env: {
          BB_SERVER_PORT: "4444",
          NODE_ENV: "development",
        },
      }),
    ).toThrow("BB_DEV_APP_PORT is required to run the app dev server");
  });
});
