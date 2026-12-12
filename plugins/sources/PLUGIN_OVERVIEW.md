Sources picks up the links and files mentioned in a conversation and keeps them in one short list beside the thread, so you can get back to a doc, a pull request or a design without scrolling through the transcript.

## Where to find it

- **Thread context card:** a Sources section appears as soon as the thread has something in it.
- **Info tab:** always shows Sources, so you can add the first one to any thread. On phones and narrow windows, look here.

## Adding sources

- **Automatically:** the links, images and file paths in your messages and the agent's replies, read the same way chat reads them, and the files you attach. The settings below decide which. A file is checked once, when it is first mentioned; one that wasn't there is left out until it is mentioned again. Folder links show with a folder icon.
- **By hand:** click **+**, paste a link or file path, and add a title if you like.
- **From the thread:** right-click (or long-press) a link or file path in a message, or open the ⋯ menu of a previewed file, and choose **Add to Sources** or **Pin in Sources**.
- **By the agent:** agents can save sources worth coming back to with the `save_sources` tool.

Sources you add, pin, or the agent saves always show, whatever the settings say.

## Keeping it tidy

- Links show their link text as the title, otherwise their host and path. Files show their name and folder, and open in bb's file preview on the machine they were first found on; the same path on another machine is listed separately.
- Pin what matters to keep it on top. Drag pinned rows to reorder them, or use **Move up** and **Move down** in their ⋯ menu.
- The ⋯ menu also opens, copies or removes a source. A removed source stays removed when the thread mentions it again.

## Settings

- **Auto add web links** (on): add links in messages and the agent's replies.
- **Auto add file links** (on): add files linked, mentioned or attached in messages and the agent's replies.
- **Auto add web link domains** (empty): only auto add links on these domains and their subdomains, one per line. Empty allows any domain.
- **Auto add file extensions** (`md` and images): only auto add files with these extensions, one per line. Empty allows any file.
- **Show site icons** (on): shows each site's icon, fetched from Google (`www.google.com/s2/favicons`) using only the site's domain. Local, private, Tailscale and bb Connect addresses are never sent.

Images follow the web link or file link settings, depending on where they point. Changing a setting updates the list right away, including sources collected earlier.

## Good to know

Sources starts tracking threads when the plugin is turned on. For threads from before that, it picks up from their latest message rather than rescanning their history.

## CLI

- `bb sources list [thread-id] [--json | --markdown]`
- `bb sources add <url-or-path> [--title <title>] [--pin] [--host <host-id>] [--thread <thread-id>]`
- `bb sources remove <url-or-path> [--host <host-id>] [--thread <thread-id>]`
- `bb sources pin <url-or-path>` and `bb sources unpin <url-or-path>`
- `bb sources move <url-or-path> --before <other>` (or `--after`, `--first`, `--last`)
