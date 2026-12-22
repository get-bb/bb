import { open, realpath } from "node:fs/promises";
import path from "node:path";
import type { ProviderInstallationCommand } from "../provider-maintenance.js";
import { formatCommand } from "./provider-maintenance-kit.js";

const CHECKSUM_TIMEOUT_MS = 15_000;

const MANAGED_PATH_PATTERN =
  /\/(?:Cellar|Caskroom|homebrew|\.?linuxbrew|node_modules|mise|\.asdf|\.volta|[^/]+\.app)\//u;
const SYSTEM_PATH_PATTERN =
  /^\/(?:usr\/(?!local\/)|bin\/|sbin\/|nix\/|snap\/|System\/)/u;

const NATIVE_EXECUTABLE_MAGIC = new Set(["7f454c46", "cffaedfe", "cafebabe"]);

async function isNativeExecutable(filePath: string): Promise<boolean> {
  const handle = await open(filePath, "r").catch(() => null);
  if (handle === null) return false;
  try {
    const buffer = Buffer.alloc(4);
    await handle.read(buffer, 0, buffer.length, 0);
    return NATIVE_EXECUTABLE_MAGIC.has(buffer.toString("hex"));
  } finally {
    await handle.close();
  }
}

export async function resolveStandaloneExecutable(
  executablePath: string | null,
  name: string,
): Promise<string | null> {
  if (executablePath === null || process.platform === "win32") return null;
  const resolved = await realpath(executablePath).catch(() => null);
  if (
    resolved === null ||
    path.basename(resolved) !== name ||
    MANAGED_PATH_PATTERN.test(resolved) ||
    SYSTEM_PATH_PATTERN.test(resolved)
  ) {
    return null;
  }
  return (await isNativeExecutable(resolved)) ? resolved : null;
}

export async function fetchReleaseChecksum(
  url: string,
  asset: string,
): Promise<string | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(CHECKSUM_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    for (const line of (await response.text()).split(/\r?\n/u)) {
      const match = line.match(/^([0-9a-f]{64})\s+\*?(\S+)$/iu);
      if (match?.[1] !== undefined && match[2] === asset) {
        return match[1].toLowerCase();
      }
    }
    return null;
  } catch {
    return null;
  }
}

export type StandaloneUpdateLayout =
  | { kind: "binary"; executable: string }
  | { kind: "directory"; executable: string; root: string }
  | {
      kind: "releases";
      link: string;
      releasesDirectory: string;
      releaseName: string;
      entrypoint: string;
    };

export interface StandaloneUpdateSource {
  url: string;
  version: string;
  layout: StandaloneUpdateLayout;
}

const STANDALONE_UPDATE_SCRIPT = String.raw`set -eu
url=$1 sha=$2 version=$3 kind=$4 target=$5 root=$6 releases=$7 release=$8
dir=$(dirname "$target")
tmp= stage= swapping= elevate=
as_owner() { if [ -n "$elevate" ]; then sudo -n -- "$@"; else "$@"; fi; }
cleanup() {
  status=$?
  trap - EXIT
  set +e
  if [ -n "$swapping" ]; then
    echo "Update failed; restoring the previous version." >&2
    for entry in "$stage"/old/*; do
      [ -e "$entry" ] || [ -L "$entry" ] || continue
      as_owner rm -rf "$dir/$(basename "$entry")"
      as_owner mv "$entry" "$dir/"
    done
  fi
  if [ -n "$stage" ]; then as_owner rm -rf "$stage"; fi
  if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
check_version() {
  found=$("$1" --version </dev/null 2>&1) || { echo "The downloaded program does not run on this machine: $found" >&2; exit 1; }
  case " $found " in
    *[!0-9.]"$version"[!0-9.]*) ;;
    *) echo "Expected version $version but the download reports: $found" >&2; exit 1 ;;
  esac
}
[ -w "$dir" ] || elevate=1
if [ -n "$releases" ] && [ ! -w "$releases" ]; then elevate=1; fi
if [ -n "$elevate" ]; then
  if ! command -v sudo >/dev/null 2>&1 || ! sudo -n true >/dev/null 2>&1; then
    echo "Permission denied: $target belongs to an administrator, and bb cannot use sudo on this machine without a password. Allow passwordless sudo for $(id -un), or update it from an administrator account." >&2
    exit 1
  fi
  echo "Using sudo to update $target"
fi
tmp=$(mktemp -d "\${TMPDIR:-/tmp}/bb-provider-update.XXXXXX")
echo "Downloading $url"
curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time 60 "$url" -o "$tmp/download"
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$tmp/download")
else
  actual=$(shasum -a 256 "$tmp/download")
fi
if [ "\${actual%% *}" != "$sha" ]; then
  echo "Checksum mismatch for $url" >&2
  exit 1
fi
echo "Checksum verified"
if [ "$kind" = binary ]; then
  new=$tmp/download
else
  mkdir "$tmp/unpacked"
  tar -xzf "$tmp/download" -C "$tmp/unpacked"
  new=$tmp/unpacked/$root
fi
base=$dir
if [ "$kind" = releases ]; then base=$releases; fi
stage=$(as_owner mktemp -d "$base/.bb-update.XXXXXX")
as_owner cp -R "$new" "$stage/new"
as_owner chmod -R u+rwX,go+rX,go-w "$stage"
case "$kind" in
  binary)
    as_owner chmod 755 "$stage/new"
    check_version "$stage/new"
    as_owner mv -f "$stage/new" "$target"
    ;;
  directory)
    check_version "$stage/new/$(basename "$target")"
    as_owner mkdir "$stage/old"
    swapping=1
    for entry in "$stage"/new/*; do
      name=$(basename "$entry")
      if [ -e "$dir/$name" ] || [ -L "$dir/$name" ]; then
        as_owner mv "$dir/$name" "$stage/old/"
      fi
      as_owner mv "$entry" "$dir/"
    done
    swapping=
    ;;
  releases)
    entrypoint=$9
    check_version "$stage/new/$entrypoint"
    as_owner touch "$stage/new/.installed-by-bb"
    previous=$(readlink "$target")
    as_owner rm -rf "$releases/$release"
    as_owner mv "$stage/new" "$releases/$release"
    relink() {
      as_owner ln -s "$1" "$stage/link"
      as_owner mv -f "$stage/link" "$2"
    }
    for tool in "$releases/$release/$(dirname "$entrypoint")"/*; do
      link=$dir/$(basename "$tool")
      if [ "$link" != "$target" ] && [ -L "$link" ] && [ "$(dirname "$(readlink "$link")")" = "$(dirname "$previous")" ]; then
        relink "$tool" "$link"
      fi
    done
    relink "$releases/$release/$entrypoint" "$target"
    for old in "$releases"/*/; do
      old=\${old%/}
      if [ -e "$old/.installed-by-bb" ] && [ "$old" != "$releases/$release" ] && [ "$old/$entrypoint" != "$previous" ]; then
        as_owner rm -rf "$old"
      fi
    done
    ;;
esac
echo "Installed $version at $target"
`.replaceAll("\\${", "${");

export function standaloneUpdateDisplayCommand(
  source: StandaloneUpdateSource,
): string {
  const download = formatCommand("curl", ["-fsSL", source.url]);
  const { layout } = source;
  switch (layout.kind) {
    case "binary":
      return `${download} -o ${formatCommand(layout.executable, [])}`;
    case "directory":
      return `${download} | ${formatCommand("tar", ["-xz", "-C", path.dirname(layout.executable)])}`;
    case "releases":
      return `${download} | ${formatCommand("tar", ["-xz", "-C", path.join(layout.releasesDirectory, layout.releaseName)])}`;
  }
}

export function standaloneUpdateCommand(
  source: StandaloneUpdateSource & { sha256: string },
): ProviderInstallationCommand {
  const { layout } = source;
  const layoutArgs =
    layout.kind === "releases"
      ? [
          layout.link,
          ".",
          layout.releasesDirectory,
          layout.releaseName,
          layout.entrypoint,
        ]
      : [
          layout.executable,
          layout.kind === "directory" ? layout.root : "",
          "",
          "",
        ];
  return {
    command: "sh",
    args: [
      "-c",
      STANDALONE_UPDATE_SCRIPT,
      "bb-provider-update",
      source.url,
      source.sha256,
      source.version,
      layout.kind,
      ...layoutArgs,
    ],
    displayCommand: standaloneUpdateDisplayCommand(source),
  };
}
