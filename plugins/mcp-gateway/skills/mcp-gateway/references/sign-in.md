# Signing in to a server

You can't sign in for the user. In a thread, bb shows them a sign-in card when a
call needs it (or call `bb_mcp_sign_in`). From a terminal, a call fails with
`<name> needs you to sign in`; start the sign-in yourself and let them finish
it:

```sh
bb mcp-gateway sign-in <connection> [--origin <address>] [--json]
```

It prints an address that works for 10 minutes. Give it to the user as a link.
bb stores the token and never prints it. Afterwards
`bb mcp-gateway test <connection>` exits 0.

`--origin` is the address the user opens bb at, such as `https://you.getbb.app`,
because the sign-in comes back there. It must be one of this bb's own addresses
or this machine. Without it bb uses its public https address, or else this
machine.

## When it doesn't finish

- **The browser ends on a page that doesn't load** (bb runs on another machine):
  ask for the address it ended on, and run
  `bb mcp-gateway finish-sign-in '<that address>'`.
- **The service doesn't let bb register itself**: the command prints a redirect
  address. The user creates an OAuth app at the service with it and gives you
  the client ID: `bb mcp-gateway sign-in <connection> --client-id <id>`. If the
  app has a secret, the user runs this in their own terminal:
  `printf '%s' "$SECRET" | bb mcp-gateway sign-in <connection> --client-id <id> --client-secret-stdin`.

`bb mcp-gateway sign-out <connection>` withdraws the token at the service when
it can, and deletes it from bb.
