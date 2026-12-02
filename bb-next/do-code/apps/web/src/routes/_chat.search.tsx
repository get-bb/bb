// do-code: `/search`, where the platform's rail entry "Search" goes: the inbox's own search
// field, opened over the threads that were last open. The address is put back to those, so Back
// goes where the person was before they chose Search.
import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

import { useAppSidebar } from "../components/shell/appSidebar";
import { openInboxSearch } from "../components/sidebar/inboxSearch";
import { useNavigateToThreads } from "../components/sidebar/mainAppLocation";

function SearchRoute() {
  const { isMobile, setOpen, setOpenMobile } = useAppSidebar();
  const navigateToThreads = useNavigateToThreads();
  useEffect(() => {
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
    openInboxSearch();
    void navigateToThreads({ replace: true });
    // Once, as the place is reached.
  }, []);
  return null;
}

export const Route = createFileRoute("/_chat/search")({ component: SearchRoute });
