/**
 * Do Code's own: the signed-in person (their picture, else their initials), with "Sign out": at the foot of the rail
 * on a wide screen, and at the foot of the mobile sidebar, beside the settings icon.
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { CircleUserRoundIcon, LogOutIcon } from "~/lib/icons";
import { useEffect, useState } from "react";

import { ACCOUNT_API_PREFIX } from "../doCode";
import { forgetPushOnSignOut } from "../doCodePush";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { useWorkspacesStore } from "./docode/workspaces";

interface Account {
  readonly name: string;
  readonly email: string;
  /** Their picture's address, or null for their initials. */
  readonly image: string | null;
}

const accountUrl = (path: string) =>
  resolvePrimaryEnvironmentHttpUrl(`${ACCOUNT_API_PREFIX}${path}`);

/** Better Auth's session: `{ user: { name, email, image } }`, or `null` when signed out. */
async function readAccount(): Promise<Account | null> {
  const response = await fetch(accountUrl("/get-session"), { credentials: "include" });
  if (!response.ok) return null;
  const session: unknown = await response.json();
  const user = (session as { user?: { name?: unknown; email?: unknown; image?: unknown } } | null)
    ?.user;
  if (!user || typeof user.email !== "string") return null;
  return {
    name: typeof user.name === "string" ? user.name : "",
    email: user.email,
    image: typeof user.image === "string" && user.image !== "" ? user.image : null,
  };
}

async function signOut(): Promise<void> {
  try {
    // The server forgets this browser first: notifications are the person's who is leaving.
    await forgetPushOnSignOut();
    await fetch(accountUrl("/sign-out"), {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  } finally {
    // A full load, so that nothing of the signed-in person stays in memory.
    window.location.assign("/login");
  }
}

/** Up to two letters for an avatar: of the name's first and last words, else the email's. */
function accountInitials(account: Account | null): string | null {
  if (account === null) return null;
  const words = account.name.trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length === 0
      ? account.email.slice(0, 2)
      : words.length === 1
        ? words[0]!.slice(0, 2)
        : `${words[0]![0]}${words.at(-1)![0]}`;
  return letters.toUpperCase() || null;
}

export function DoCodeAccountMenu({
  rail = false,
}: {
  /** In the rail: a round avatar, and the menu opens to its right. */
  rail?: boolean;
} = {}) {
  const [session, setAccount] = useState<Account | null>(null);
  // The settings pages keep the signed-in person in a store and read it again after a
  // change (a new name on the Account page), so what they know is the newer of the two.
  const me = useWorkspacesStore((store) => store.me);
  const account: Account | null =
    me === null ? session : { name: me.name, email: me.email, image: me.image };

  useEffect(() => {
    let cancelled = false;
    readAccount().then(
      (next) => {
        if (!cancelled) setAccount(next);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const initials = accountInitials(account);
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <DropdownMenu
      presentation="adaptive"
      isMenuOpen={menuOpen}
      onOpenChange={setMenuOpen}
      placement={rail ? "end" : "above"}
      alignment={rail ? "end" : "start"}
      menuWidth={224}
      header={
        menuOpen ? (
          <div className="flex min-w-0 flex-col gap-0.5 px-3 pt-2.5 pb-1">
            <Text type="body" weight="semibold" maxLines={1}>
              {account === null ? "Signed in" : account.name || account.email}
            </Text>
            {account !== null && account.name !== "" ? (
              <Text type="supporting" color="secondary" maxLines={1}>
                {account.email}
              </Text>
            ) : null}
          </div>
        ) : undefined
      }
      renderTrigger={(trigger) => (
        <IconButton
          {...trigger}
          label="Account"
          variant="ghost"
          size={rail ? "md" : "sm"}
          icon={
            // The person's initials wherever the account is shown: in the rail and at the foot
            // of a phone's drawer (which drew a generic person there).
            account !== null && initials !== null ? (
              <Avatar
                name={account.name || account.email}
                size="sm"
                tooltip={false}
                {...(account.image !== null ? { src: account.image } : {})}
              />
            ) : (
              <CircleUserRoundIcon className="size-4" />
            )
          }
        />
      )}
      items={[
        {
          icon: <LogOutIcon className="size-4" />,
          label: "Sign out",
          onClick: () => void signOut(),
        },
      ]}
    />
  );
}
