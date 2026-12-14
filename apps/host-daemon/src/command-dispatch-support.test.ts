import { CompetingTurnError } from "@bb/agent-runtime";
import { COMPETING_TURN_ERROR_CODE } from "@bb/host-daemon-contract";
import { BRIDGE_JSON_RPC_ERRORS } from "@bb/provider-bridge-protocol";
import {
  JsonRpcRequestTimeoutError,
  JsonRpcResponseError,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { describe, expect, it } from "vitest";
import {
  CommandDispatchError,
  getErrorCode,
} from "./command-dispatch-support.js";

describe("command dispatch support", () => {
  it("reports a runtime competing-turn refusal with the contract error code", () => {
    expect(getErrorCode(new CompetingTurnError("thread-1"))).toBe(
      COMPETING_TURN_ERROR_CODE,
    );
    expect(
      getErrorCode(
        new CommandDispatchError(
          COMPETING_TURN_ERROR_CODE,
          "Refusing to start a competing turn while thread-1 is still starting",
        ),
      ),
    ).toBe("competing_turn");
    expect(getErrorCode(new Error("Refusing to start a competing turn"))).toBe(
      "command_failed",
    );
  });

  it("classifies a bridge missing-executable rejection without sniffing its message", () => {
    expect(
      getErrorCode(
        new JsonRpcResponseError(
          BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE,
          "bb could not find the Codex CLI on this machine.",
        ),
      ),
    ).toBe("missing_executable");
    expect(
      getErrorCode(
        new JsonRpcResponseError(
          BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
          "bb could not find the Codex CLI on this machine.",
        ),
      ),
    ).toBe("command_failed");
  });

  it("classifies a missing provider session, but not an archived one, as provider_session_unavailable", () => {
    expect(
      getErrorCode(
        new JsonRpcResponseError(
          BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
          "custom missing session prose",
        ),
      ),
    ).toBe("provider_session_unavailable");
    expect(
      getErrorCode(
        new JsonRpcResponseError(
          BRIDGE_JSON_RPC_ERRORS.SESSION_NOT_RESTORABLE,
          "session is archived",
          {
            kind: "sessionArchived",
            message: "session is archived",
            retryable: true,
          },
        ),
      ),
    ).toBe("command_failed");
  });

  it("classifies bridge and runtime provider timeouts as provider_timeout", () => {
    expect(
      getErrorCode(
        new JsonRpcResponseError(
          BRIDGE_JSON_RPC_ERRORS.PROVIDER_TIMEOUT,
          "custom timeout prose",
        ),
      ),
    ).toBe("provider_timeout");
    expect(getErrorCode(new JsonRpcRequestTimeoutError("thread/start"))).toBe(
      "provider_timeout",
    );
  });
});
