import { normalize, parse, relative, sep } from "node:path";
import { isPathWithinDirectory } from "@bb/process-utils";
import { isJsonObject } from "./session/decode.js";
import {
  isAcpLocalAbsolutePath,
  resolveAcpToolCallPath,
  type AcpToolCallOperationInput,
} from "./tool-call-operation.js";

type Operation = "edit" | "create" | "delete";

const supportedRawPathFields = new Set([
  "path",
  "filePath",
  "file_path",
  "filepath",
  "target_file",
  "parentDir",
]);

function hasAmbiguousWindowsVolume(
  path: string,
  cwd: string | undefined,
): boolean {
  if (sep !== "\\" || parse(path).root !== sep) return false;
  if (!cwd) return true;
  const sessionRoot = parse(normalize(cwd)).root;
  const processRoot = parse(process.cwd()).root;
  return sessionRoot.toLowerCase() !== processRoot.toLowerCase();
}

export function droppedDiffCallId(
  raw: unknown,
  parsed: unknown,
): string | undefined {
  function diffCount(call: unknown): number {
    const content = isJsonObject(call) ? call["content"] : undefined;
    return Array.isArray(content)
      ? content.filter((item) => isJsonObject(item) && item["type"] === "diff")
          .length
      : 0;
  }
  if (
    isJsonObject(raw) &&
    typeof raw["toolCallId"] === "string" &&
    diffCount(raw) > diffCount(parsed)
  ) {
    return raw["toolCallId"];
  }
  return undefined;
}

export class FileApprovalHistory {
  private readonly targets = new Map<string, Operation | undefined>();
  private readonly writeRoots = new Set<string>();
  private conflict = false;
  private fileChange = false;
  private otherTool = false;
  private requested = false;

  constructor(private readonly cwd: string | undefined) {}

  markIncomplete(): void {
    this.fileChange = true;
    this.conflict = true;
  }

  private path(value: string): string {
    const resolved = resolveAcpToolCallPath(value, { cwd: this.cwd });
    const path = normalize(resolved);
    if (
      !value.trim() ||
      value.includes("\0") ||
      (sep === "/" && value.startsWith("\\")) ||
      !isAcpLocalAbsolutePath(resolved) ||
      hasAmbiguousWindowsVolume(path, this.cwd)
    ) {
      this.conflict = true;
    }
    return path;
  }

  observe(
    call: AcpToolCallOperationInput & { rawKind?: string | undefined },
    request = false,
  ): void {
    const { kind } = call;
    const explicit = kind === "edit" || kind === "delete" ? kind : undefined;
    const diffs = call.content?.filter((item) => item.type === "diff") ?? [];
    this.fileChange ||= explicit !== undefined || diffs.length > 0;
    this.otherTool ||= kind !== undefined && kind !== "other" && !explicit;
    if (this.otherTool || this.conflict) return;
    this.conflict ||= call.rawKind !== undefined;

    const current = new Map<string, Operation | undefined>();
    for (const diff of diffs) {
      const path = this.path(diff.path);
      const creates =
        diff.oldText == null || /^-{2,3} \/dev\/null$/.test(diff.oldText);
      if (
        (kind === "delete" && (creates || diff.newText !== "")) ||
        (!explicit && !creates && diff.newText === "")
      ) {
        this.conflict = true;
      }
      const op = creates ? "create" : (explicit ?? "edit");
      if (current.has(path) && current.get(path) !== op) this.conflict = true;
      current.set(path, op);
    }
    const locations = new Set(
      call.locations?.map(({ path }) => this.path(path)),
    );
    if (
      locations.size &&
      current.size &&
      (locations.size !== current.size ||
        [...locations].some((path) => !current.has(path)))
    )
      this.conflict = true;
    for (const path of locations) {
      if (!current.has(path)) current.set(path, explicit);
    }

    const rawPath = this.observeRawInput(call.rawInput);
    if (rawPath !== undefined) {
      if (current.size && !current.has(rawPath)) this.conflict = true;
      if (!current.has(rawPath)) current.set(rawPath, explicit);
    }
    if (this.isRootOnlyEdit(current)) {
      this.markIncomplete();
      return;
    }
    if (!current.size && !explicit && !request) return;
    if (!current.size) this.conflict = true;

    if (this.targets.size) {
      const overlap = [...current.keys()].filter((path) =>
        this.targets.has(path),
      ).length;
      if (
        (request || this.requested || overlap) &&
        (overlap !== this.targets.size || overlap !== current.size)
      ) {
        this.conflict = true;
      }
    }
    for (const [path, op] of current) {
      const previous = this.targets.get(path);
      if (op && previous && op !== previous) this.conflict = true;
      if (request && !op && !previous) this.conflict = true;
      this.targets.set(path, op ?? previous);
    }
    this.requested ||= request;
  }

  private isRootOnlyEdit(
    current: ReadonlyMap<string, Operation | undefined>,
  ): boolean {
    if (!this.writeRoots.size) return false;
    const candidates = current.size ? current : this.targets;
    const roots = [...this.writeRoots];
    return (
      candidates.size > 0 &&
      [...candidates].every(([path, op]) => {
        const change = op ?? this.targets.get(path);
        return (
          (change === "edit" || change === "create") &&
          roots.some((root) => relative(root, path) === "")
        );
      })
    );
  }

  private observeRawInput(input: unknown): string | undefined {
    if (input === undefined) return undefined;
    if (!isJsonObject(input)) {
      this.conflict = true;
      return undefined;
    }

    let path: string | undefined;
    for (const [key, field] of Object.entries(input)) {
      if (!supportedRawPathFields.has(key) || typeof field !== "string") {
        this.conflict = true;
        continue;
      }
      const resolved = this.path(field);
      if (key === "parentDir") {
        this.writeRoots.add(resolved);
        continue;
      }
      if (path !== undefined && path !== resolved) this.conflict = true;
      path = resolved;
    }
    return path;
  }

  get isFileRequest(): boolean {
    return this.fileChange || (!this.otherTool && this.targets.size > 0);
  }

  get paths(): Iterable<string> {
    return this.targets.keys();
  }

  grantKey(writeScope: string | null): string | null {
    if (
      !this.requested ||
      !this.fileChange ||
      this.otherTool ||
      this.conflict ||
      !this.targets.size
    ) {
      return null;
    }
    const entries = [...this.targets];
    if (
      new Set(this.targets.values()).size > 1 &&
      entries.some(([parent, op]) =>
        entries.some(
          ([child, other]) =>
            op !== other && isPathWithinDirectory(parent, child),
        ),
      )
    ) {
      return null;
    }
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return JSON.stringify([writeScope, entries]);
  }
}
