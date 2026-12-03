import type { ChromeMenuSection } from "./chrome.js";

export interface ChromeMenuContractChoice {
  label: string;
  selected: boolean;
  disabled: boolean;
}

export interface ChromeMenuContractRow {
  id: string;
  section: number;
  name: string;
  disabled: boolean;
  destructive: boolean;
  choices?: {
    heading: string | null;
    items: ChromeMenuContractChoice[];
    hint: string | null;
  };
}

export interface ChromeMenuContract {
  wire: ChromeMenuSection[];
  rows: ChromeMenuContractRow[];
}

export const CHROME_MENU_CONTRACT: ChromeMenuContract = {
  wire: [
    {
      entries: [
        { id: "bb--core%2FcopyLink", label: "Copy link", symbol: "doc.on.doc" },
        {
          id: "bb--core%2FnewThreadInEnvironment",
          label: "New thread here",
          accessibilityLabel: "New thread in environment",
          symbol: "plus.bubble",
        },
      ],
    },
    {
      entries: [
        { id: "bb--core%2Fpin", label: "Pin", symbol: "pin" },
        {
          id: "push-notifications%2Fnotifications",
          label: "Notifications",
          accessibilityLabel: "Notifications, Needs input only",
          symbol: "bell.badge",
          detail: "Needs input only",
          heading: "Notify me about",
          hint: "Limited by a parent thread",
          children: [
            {
              id: "push-notifications%2Fnotifications/default",
              label: "Same as default",
              selected: true,
            },
            {
              id: "push-notifications%2Fnotifications/all",
              label: "All activity",
            },
            {
              id: "push-notifications%2Fnotifications/muted",
              label: "Muted",
              disabled: true,
            },
          ],
        },
      ],
    },
    {
      entries: [
        {
          id: "bb--core%2Fdelete",
          label: "Delete",
          symbol: "trash",
          destructive: true,
        },
        {
          id: "bb--core%2Farchive",
          label: "Archive",
          symbol: "archivebox",
          disabled: true,
        },
      ],
    },
  ],
  rows: [
    {
      id: "bb--core%2FcopyLink",
      section: 0,
      name: "Copy link",
      disabled: false,
      destructive: false,
    },
    {
      id: "bb--core%2FnewThreadInEnvironment",
      section: 0,
      name: "New thread in environment",
      disabled: false,
      destructive: false,
    },
    {
      id: "bb--core%2Fpin",
      section: 1,
      name: "Pin",
      disabled: false,
      destructive: false,
    },
    {
      id: "push-notifications%2Fnotifications",
      section: 1,
      name: "Notifications, Needs input only",
      disabled: false,
      destructive: false,
      choices: {
        heading: "Notify me about",
        items: [
          { label: "Same as default", selected: true, disabled: false },
          { label: "All activity", selected: false, disabled: false },
          { label: "Muted", selected: false, disabled: true },
        ],
        hint: "Limited by a parent thread",
      },
    },
    {
      id: "bb--core%2Fdelete",
      section: 2,
      name: "Delete",
      disabled: false,
      destructive: true,
    },
    {
      id: "bb--core%2Farchive",
      section: 2,
      name: "Archive",
      disabled: true,
      destructive: false,
    },
  ],
};
