export const PLUGIN_HOST_CALL_MAX_TIMEOUT_MS = 30 * 60_000;
export const COMMAND_TIMEOUT_MS = 30_000;
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const LEASE_TIMEOUT_MS = 30_000;
export const HOST_RECONNECT_GRACE_MS = LEASE_TIMEOUT_MS;

export { ARCHIVE_UNDO_GRACE_MS } from "@bb/domain";
