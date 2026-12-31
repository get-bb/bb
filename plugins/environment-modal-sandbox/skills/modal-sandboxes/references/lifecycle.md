# Machine lifecycle and RPC

## Pause and resume

- Pausing drains bb's work, stops the daemon, saves a snapshot, records it, and
  then ends the compute. If the save fails, the compute stays while it exists.
- An idle pause waits while a thread is starting, an environment is being made,
  or a checkout is being set up. The next sweep tries again.
- When compute is gone, bb never quietly restores an older snapshot. A
  checkpoint from an interrupted planned pause can still be recovered.
- Restoring doesn't rerun `.bb-env-setup.sh`. bb runs it after creating a
  checkout, and `.bb-env-teardown.sh` when removing an environment it owns.
  Folders the user maintains skip both.
- Cancelling a launch prevents a sandbox that hasn't been requested yet. A
  shared image build may still finish.

## Allocation cleanup

The plugin records each machine before it asks Modal for it, including resumed
ones, and checks only those once a minute.

- An allocation leaves the list once Modal confirms it stopped. Failed lookups
  and account changes keep it.
- A pending create can be found again by its saved name, and expires after the
  requested lifetime.
- An allocation without a matching machine is reported, and kept until Modal
  confirms that it is gone.
- If compute is running for a machine that bb marks suspended, the plugin asks
  bb to reconcile it, which starts a save and stop. Do the same by hand with
  `bb machine reconcile <machine> --json`. The CLI waits for it to finish.

This runs even when idle pausing is off. Debug sandboxes have their own
ownership and expiry.

## RPC

Call through `sdk.plugins.callRpc`:

```text
account.inspect
image.definition | image.set({dockerfile}) | image.reset    return {dockerfile, customized}
image.build({})
sandbox.run({}) | sandbox.exec({sandboxId, command}) | sandbox.stop({sandboxId})
machine.inspect({hostId})
```

`image.build` and `sandbox.run` cost money.
