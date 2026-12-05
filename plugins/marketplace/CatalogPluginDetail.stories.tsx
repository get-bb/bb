import { useState } from "react";
import { Dialog, DialogContent } from "@bb/shared-ui/dialog";
import {
  CatalogPluginDetailView,
  CatalogPluginDetailBanner,
} from "./CatalogPluginDetail";
import { CatalogInstallConfirmation } from "./CatalogInstallDialog";
import type { PluginCatalogSearchEntry } from "./data";

export default { title: "Marketplace/Listing" };
const UNINSTALLED_CATALOG_PLUGIN = {
  entryId: "github",
  marketplace: "bb-official",
  pluginId: "github",
  displayName: "GitHub",
  description: "Browse GitHub issues and pull requests without leaving bb.",
  icon: "Github",
  iconUrl: null,
  iconTinted: false,
  categoryId: "code-and-reviews",
  category: "Code & Reviews",
  overview: `Review pull requests and triage issues from the thread you are working in.

## What you get

- A pull request panel with checks, reviews, and the diff for the current branch.
- Issue search that attaches an issue to the thread as context.
- A \`bb github\` command for agents to open, update, and comment on pull requests.

## How it works

Sign in once with \`gh auth login\`. The plugin reuses your GitHub CLI session and never stores a token of its own.`,
  screenshots: [],
  collections: [],
  source: "builtin:github",
  repositoryUrl: null,
  marketplaceDisplayName: "BB Official",
  publisherKey: "bb-official",
  publisherLabel: "BB Official",
  official: true,
  listings: [],
  author: null,
  installed: false,
  conflictingInstallSource: null,
  installedByDefault: false,
  installs: null,
  compatible: true,
  incompatibleReason: null,
} satisfies PluginCatalogSearchEntry;

function Listing({ entry }: { entry: PluginCatalogSearchEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <CatalogPluginDetailBanner entry={entry} onOpenPlugin={() => {}} />
      <CatalogPluginDetailView
        entry={entry}
        onInstall={() => setOpen(true)}
        catalogEntries={[entry]}
        onOpenPlugin={() => {}}
        installJob={null}
        cancelInstall={() => {}}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <CatalogInstallConfirmation
            initial={entry}
            onCancel={() => setOpen(false)}
            onInstall={() => setOpen(false)}
            sourceDisclosure={null}
            pending={false}
            installError={null}
            disabled={false}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
export const BeforeOwnership = () => (
  <Listing entry={UNINSTALLED_CATALOG_PLUGIN} />
);
export const Incompatible = () => (
  <Listing
    entry={{
      ...UNINSTALLED_CATALOG_PLUGIN,
      compatible: false,
      incompatibleReason: "Requires bb 0.20 or newer.",
    }}
  />
);
