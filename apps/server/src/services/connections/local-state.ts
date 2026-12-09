import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { deleteSecretFile, writeSecretFile } from "@bb/secret-storage";
import { z } from "zod";

const CONNECTIONS_DIR = "connections";
const PLACEMENT_FILE = "placement.json";
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;

const tokensSchema = z
  .object({
    accessToken: z.string().min(1),
    accessExpiresAt: z.number().int(),
    refreshToken: z.string().min(1),
  })
  .strict();
export type ConnectionTokens = z.infer<typeof tokensSchema>;

const placementSchema = z
  .object({ device: z.number(), inode: z.number() })
  .strict();

export type ConnectionPlacement = "same" | "moved" | "unrecorded";

export interface ConnectionLocalState {
  readTokens(id: string): Promise<ConnectionTokens | null>;
  writeTokens(id: string, tokens: ConnectionTokens): Promise<void>;
  deleteTokens(id: string): Promise<void>;
  placement(): Promise<ConnectionPlacement>;
  recordPlacement(): Promise<void>;
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export function createConnectionLocalState(
  dataDir: string,
): ConnectionLocalState {
  const dir = join(dataDir, CONNECTIONS_DIR);
  const ensureDir = () => mkdir(dir, { recursive: true, mode: 0o700 });
  const tokenPath = (id: string): string => {
    if (!CONNECTION_ID_PATTERN.test(id)) {
      throw new Error(`invalid workspace connection id ${JSON.stringify(id)}`);
    }
    return join(dir, `${id}.json`);
  };
  const currentPlacement = async () => {
    const info = await stat(dataDir);
    return { device: info.dev, inode: info.ino };
  };

  return {
    async readTokens(id) {
      const raw = await readOptional(tokenPath(id));
      return raw === null ? null : tokensSchema.parse(JSON.parse(raw));
    },

    async writeTokens(id, tokens) {
      await ensureDir();
      await writeSecretFile(
        tokenPath(id),
        JSON.stringify(tokensSchema.parse(tokens)),
      );
    },

    async deleteTokens(id) {
      await deleteSecretFile(tokenPath(id));
    },

    async placement() {
      const raw = await readOptional(join(dir, PLACEMENT_FILE));
      if (raw === null) return "unrecorded";
      const recorded = placementSchema.safeParse(JSON.parse(raw));
      if (!recorded.success) return "moved";
      const current = await currentPlacement();
      return recorded.data.device === current.device &&
        recorded.data.inode === current.inode
        ? "same"
        : "moved";
    },

    async recordPlacement() {
      await ensureDir();
      await writeSecretFile(
        join(dir, PLACEMENT_FILE),
        JSON.stringify(await currentPlacement()),
      );
    },
  };
}
