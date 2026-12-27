# Sandbox images

## Change the Default image

```sh
bb modal image show > Dockerfile
# edit it
bb modal image set --file ./Dockerfile
bb modal image reset          # back to the bundled one
```

- Only one `FROM`, followed by `RUN`, `ENV`, `WORKDIR`, and `USER`. No `COPY`,
  `ADD`, build context, or multi-stage builds. At most 65,536 characters.
- A definition that fails validation isn't saved.
- It applies to the whole plugin and to new machines only. Saving doesn't build;
  the next launch does, or reuses an identical image.
- The image supplies tools. bb installs its own daemon when the machine starts.
- `--file` is read on the current thread's machine, or the server outside a
  thread. A bb harness thread has no environment, so don't use `--file` there.
  Use the settings editor or the `image.set({dockerfile})` RPC.

Settings can also hold more named images, from a Dockerfile or a Modal image ID.

## Debug an image

```sh
bb modal image build --json
bb modal sandbox run --json
bb modal sandbox exec <sandbox> -- bash -lc 'node --version && which git'
bb modal sandbox stop <sandbox> --json
```

1. `build` builds the saved Dockerfile and returns the image ID and the last
   65,536 characters of the log, on failure too. Output isn't streamed. A build
   already submitted can finish even if you cancel.
2. `run` starts a throwaway sandbox from it, and returns `sandboxId`, `imageId`,
   `expiresAt`, and `logs`. It expires after 30 minutes and has no bb
   credentials, daemon, project, or setup script. Files and processes stay
   between `exec` calls.
3. Put what worked into the Dockerfile, save it, and check it in a new sandbox.
4. `stop` it. The cached image stays.

`exec` passes everything after `--` as it is, so use `bash -lc` for shell syntax
and put `--json` before `--`. A command gets 60 seconds and 128 KiB per stream.
The exit code is the command's own; JSON returns `{exitCode,stdout,stderr}`.

`exec` and `stop` only accept sandboxes that `bb modal sandbox run` made in the
same Modal account, never a bb machine.
