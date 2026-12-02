/**
 * The last resort: every promise in the backend has a handler, so one that fails with none is a
 * bug. Rather than serve on in a state nobody planned for, it is logged and the process exits 1;
 * the platform starts the backend again, and the start-up pass takes up what was left.
 */
export const exitOnUnhandledRejection = () => {
  process.on("unhandledRejection", (reason) => {
    console.error(
      "A promise failed with nothing to handle it; exiting to be started again:",
      reason,
    );
    process.exit(1);
  });
};
