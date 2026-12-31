// Start processes the way bb does: found on the user's PATH, also from the desktop app.
export {
  experimental_execHostFile as execHostFile,
  experimental_execHostFileCallback as execHostFileCallback,
  experimental_forkHostProcess as forkHostProcess,
  experimental_hostToolchain as hostToolchain,
  experimental_spawnHostProcess as spawnHostProcess,
} from "@get-bb/plugin-sdk/process";
