import * as path from "node:path";

export type ServiceFile = { path: string; content: string; enable: string[][] };

const quote = (value: string) =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/**
 * What it takes to keep the daemon running across logins and restarts: a unit file and the
 * commands that load it. Nothing here touches the machine; the caller writes and runs.
 *
 * One per bb box the computer is paired with, named by its folder's key (`bb-box-daemon-<key>`,
 * `com.bb-box.daemon.<key>`), and told its folder: never Do Code's own daemon's unit.
 */
export function serviceFile(options: {
  platform: NodeJS.Platform;
  home: string;
  node: string;
  script: string;
  args: string[];
  logFile: string;
  /** The daemon's own folder (`BB_BOX_DAEMON_DIR`). */
  dir: string;
  /** Its server's folder name, `<host>-<port>` (`daemonFolderName`). */
  key: string;
}): ServiceFile | undefined {
  const command = [options.node, options.script, ...options.args];
  if (options.platform === "linux") {
    const name = `bb-box-daemon-${options.key}.service`;
    const unit = path.join(options.home, ".config/systemd/user", name);
    return {
      path: unit,
      content: `[Unit]
Description=bb box's program for ${options.args[0] ?? options.key}
After=network-online.target

[Service]
Environment=${quote(`BB_BOX_DAEMON_DIR=${options.dir}`)}
ExecStart=${command.map(quote).join(" ")}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`,
      enable: [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "--now", name],
      ],
    };
  }
  if (options.platform === "darwin") {
    const label = `com.bb-box.daemon.${options.key}`;
    const plist = path.join(
      options.home,
      `Library/LaunchAgents/${label}.plist`,
    );
    const escape = (value: string) =>
      value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
    return {
      path: plist,
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>BB_BOX_DAEMON_DIR</key><string>${escape(options.dir)}</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
${command.map((part) => `    <string>${escape(part)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${escape(options.logFile)}</string>
  <key>StandardErrorPath</key><string>${escape(options.logFile)}</string>
</dict>
</plist>
`,
      enable: [
        ["launchctl", "unload", plist],
        ["launchctl", "load", plist],
      ],
    };
  }
  return undefined;
}
