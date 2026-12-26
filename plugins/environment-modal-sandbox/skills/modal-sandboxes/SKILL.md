---
name: modal-sandboxes
description: "Connects Modal and runs bb threads and machines in Modal cloud sandboxes, including their image, size, pausing, and removal. Use when the user wants a cloud sandbox or Modal machine, when one fails to build, start, pause, or resume, or when changing or debugging the sandbox image."
---

# Modal machines

Builds, sandboxes, and machines cost money on the user's Modal account. Allocate
them only when the task calls for it, and remove what you made.

## Set up

1. Install `builtin:environment-modal-sandbox`. The user sets `tokenId` and
   `tokenSecret` in the plugin's settings; never print them. `appName` defaults
   to `bb-sandboxes`.
2. Test the connection with `bb modal account inspect --json`. It allocates
   nothing. Exit 1 means the setup or connection failed, and the JSON says why.
3. The project needs a Git remote, credentials to clone it, and a bb server
   address that Modal can reach.

## Start a thread in a new sandbox

```sh
bb thread spawn --project <id> --environment-provider modal-sandbox --prompt "..."
```

bb creates the machine, clones the project, and runs setup. Don't pass a machine
selector with it. The machine goes away after its last live thread is archived.
If the clone fails, the machine stays so you can retry or remove it.

## Make a standalone machine

```sh
bb machine create --provider modal-sandbox --json
bb machine remove <machine> --yes --json
```

It stays until someone removes it. Removing deletes its environments, compute,
and private snapshots; shared images stay cached. In the SDK, use
`hosts.experimental_create({machineProviderId:"modal-sandbox",key})` with a
stable `key`, so that a retry doesn't make a second one.

## Size and image

New machines reserve 1 CPU and 2 GiB. Modal can burst above that, and bills
whichever is higher. The user adds named sizes and images in the plugin's
settings. Pick them by name when creating a thread:
`{"preset":"Large","image":"Node 22"}`.

Project dependencies and services belong in `.bb-env-setup.sh`, not the image.
Runtime secrets belong in the machine's environment settings; never bake them
in.

## Don't lose work

- A machine pauses after 15 idle minutes. Pausing saves the filesystem, then
  stops the compute. Resuming restores the files without running setup again.
  Interrupted turns must be continued explicitly.
- **A sandbox lives 24 hours at most, and nothing saves it before that.** Pause
  a long-running machine in time, or changes since the last pause may be lost.
- `bb machine list --json` shows whether it is suspended, and
  `bb modal machine inspect <host-id> --json` shows its expiry and saved image
  without waking it.

## Read when needed

- [references/images.md](references/images.md): change the Dockerfile, or debug
  an image in a throwaway sandbox.
- [references/lifecycle.md](references/lifecycle.md): a pause, resume, or
  cleanup behaves unexpectedly, or you are calling the plugin from code.
