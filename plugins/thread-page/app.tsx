import {
  Composer,
  Navigate,
  Shell,
  Threads,
  ThreadsView,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { addChildThreads } from "./src/context/child-threads.js";
import { addParentThread } from "./src/context/parent-thread.js";
import { addThreadInfo } from "./src/info/register.js";
import { addMessageTime } from "./src/messages/message-time.js";

export default definePlugin({
  inject: [Composer, Navigate, Shell, Threads, ThreadsView],
  apply({ shell, threadsView }) {
    addThreadInfo(shell, threadsView);
    addParentThread(threadsView);
    addChildThreads(threadsView);
    addMessageTime(threadsView);
  },
});
