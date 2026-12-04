// A backend that starts, says what is wrong, and never answers GET /bb/health: a version that
// must not go live.
console.log("silent: starting");
console.error("silent: the database is not where it should be");
setInterval(() => undefined, 1000);
process.on("SIGTERM", () => process.exit(0));
