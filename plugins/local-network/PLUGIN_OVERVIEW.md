Lets phones, browsers and machines on your own network reach this bb at an address such as `http://192.168.1.5:38886`, without another service in between.

## What you get

- **Local network** in Settings → Machines. It is off until you add it there, or with `bb server access add local-network`.
- The address of the network that this computer uses. bb leaves out virtual networks, such as the ones Docker makes, unless it can't tell which one is right.
- A new address when you join another network, within about 30 seconds.

bb opens to your network only while **Require sign-in** is on, so that only devices you signed in get in.

## How it works

This plugin finds the addresses and offers them as a way to reach bb, as the Tailscale and bb connect plugins do. bb itself opens its port on them and checks who may come in: it opens nothing until you add Local network and require sign-in, and closes everything when you turn off either one, or this plugin.

The connection is plain HTTP. For HTTPS, use Tailscale, bb connect or your own domain.
