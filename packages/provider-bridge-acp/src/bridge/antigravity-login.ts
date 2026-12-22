import { execPortableFile } from "@bb/process-utils";

const FILE_TOKEN_STORAGE_ENV = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";
const LOGIN_STATUS_TIMEOUT_MS = 5_000;
const AGY_COMMAND = /(?:^|[\\/])agy(?:\.(?:exe|cmd|bat))?$/iu;

async function isSignedIn(
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  try {
    await execPortableFile(command, ["login", "--status"], {
      cwd: process.cwd(),
      env,
      timeout: LOGIN_STATUS_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    return true;
  } catch {
    return false;
  }
}

export async function withAntigravityLogin(args: {
  dialectId: string;
  command: string;
  env: NodeJS.ProcessEnv;
}): Promise<NodeJS.ProcessEnv> {
  if (
    args.dialectId !== "antigravity" ||
    !AGY_COMMAND.test(args.command) ||
    args.env[FILE_TOKEN_STORAGE_ENV] !== undefined ||
    (await isSignedIn(args.command, args.env))
  ) {
    return args.env;
  }
  const fileStoreEnv = { ...args.env, [FILE_TOKEN_STORAGE_ENV]: "1" };
  return (await isSignedIn(args.command, fileStoreEnv))
    ? fileStoreEnv
    : args.env;
}
