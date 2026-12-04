import { describe, expect, it } from "vitest";
import { serviceFile } from "../src/service.ts";

const dir = "/home/sam/.bb-box/daemon/agent.example.com-443";
const options = {
  home: "/home/sam",
  node: "/usr/bin/node",
  script: `${dir}/daemon.cjs`,
  args: ["https://agent.example.com"],
  logFile: `${dir}/daemon.log`,
  dir,
  key: "agent.example.com-443",
};

describe("service file", () => {
  it("is a systemd user unit on Linux, of its server's own name, that restarts the daemon in its folder", () => {
    const service = serviceFile({ ...options, platform: "linux" })!;
    // Never Do Code's own daemon's unit (do-code-daemon.service), and one per bb box.
    expect(service.path).toBe(
      "/home/sam/.config/systemd/user/bb-box-daemon-agent.example.com-443.service",
    );
    expect(service.content).toContain(
      `ExecStart="/usr/bin/node" "${dir}/daemon.cjs" "https://agent.example.com"`,
    );
    expect(service.content).toContain(`Environment="BB_BOX_DAEMON_DIR=${dir}"`);
    expect(service.content).toContain("Restart=always");
    expect(service.content).not.toMatch(/do-code/i);
    expect(service.enable.at(-1)).toEqual([
      "systemctl",
      "--user",
      "enable",
      "--now",
      "bb-box-daemon-agent.example.com-443.service",
    ]);
  });

  it("is a launchd agent on macOS, of its server's own label, that keeps the daemon alive and logs to a file", () => {
    const service = serviceFile({
      ...options,
      platform: "darwin",
      home: "/Users/sam",
    })!;
    expect(service.path).toBe(
      "/Users/sam/Library/LaunchAgents/com.bb-box.daemon.agent.example.com-443.plist",
    );
    expect(service.content).toContain(
      "<key>Label</key><string>com.bb-box.daemon.agent.example.com-443</string>",
    );
    expect(service.content).toContain(
      "<string>https://agent.example.com</string>",
    );
    expect(service.content).toContain(
      `<key>BB_BOX_DAEMON_DIR</key><string>${dir}</string>`,
    );
    expect(service.content).toContain("<key>KeepAlive</key><true/>");
    expect(service.content).toContain(`<string>${dir}/daemon.log</string>`);
    expect(service.content).not.toMatch(/do-code/i);
  });

  it("quotes paths with spaces and escapes markup", () => {
    const linux = serviceFile({
      ...options,
      platform: "linux",
      script: '/home/sam/my "tools"/daemon.cjs',
    })!;
    expect(linux.content).toContain('"/home/sam/my \\"tools\\"/daemon.cjs"');
    const mac = serviceFile({
      ...options,
      platform: "darwin",
      args: ["https://a.example/?x=1&y=<2>"],
    })!;
    expect(mac.content).toContain(
      "<string>https://a.example/?x=1&amp;y=&lt;2&gt;</string>",
    );
  });

  it("is not offered where there is no supported service manager", () => {
    expect(serviceFile({ ...options, platform: "win32" })).toBe(undefined);
  });
});
