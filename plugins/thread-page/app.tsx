import {
  Composer,
  Navigate,
  Providers,
  Shell,
  Threads,
  ThreadsView,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { ThreadPage } from "@get-bb/plugin/bb-only";
import { lazy } from "@get-bb/plugin/ui";
import { addThreadActions } from "./src/actions/thread-actions.js";
import { ThreadActivity } from "./src/activity/ThreadActivity.js";
import { addChildThreads } from "./src/context/child-threads.js";
import { addParentThread } from "./src/context/parent-thread.js";
import { addThreadInfo } from "./src/info/register.js";
import { addMessageActions } from "./src/messages/message-actions.js";
import { addMessageTime } from "./src/messages/message-time.js";

const ThreadOutline = lazy(() => import("./src/rail/ThreadOutline.js"));

export default definePlugin({
  inject: [
    Composer,
    Navigate,
    Providers,
    Shell,
    ThreadPage,
    Threads,
    ThreadsView,
  ],
  apply({ composer, navigate, shell, threadPage, threads, threadsView }) {
    addThreadInfo(shell, threadsView);
    addParentThread(threadsView);
    addChildThreads(threadsView);
    addThreadActions({ composer, navigate, threads, threadsView });
    addMessageActions({ navigate, threads, threadsView });
    addMessageTime(threadsView);
    threadPage.activity.add({ id: "activity", component: ThreadActivity });
    threadsView.railOutline.add({ id: "outline", component: ThreadOutline });
  },
});
