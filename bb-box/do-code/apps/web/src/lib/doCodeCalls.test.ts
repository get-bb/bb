import { describe, expect, it } from "vite-plus/test";

import { operationOf } from "./doCodeCalls";
import * as confirm from "../components/docode/MachinesConfirm";

describe("the page's doors", () => {
  it("name Do Code's operations by their old paths", () => {
    expect(operationOf("GET", "/api/v1/machines")?.op).toBe("machines.list");
    expect(operationOf("GET", "/github/t1/status")).toEqual({
      op: "github.status",
      input: { threadId: "t1" },
    });
  });

  it("have none of what is Machines' own now, which the page never calls", () => {
    expect(operationOf("POST", "/machines")).toBeUndefined();
    expect(operationOf("DELETE", "/machines/m1")).toBeUndefined();
    expect(operationOf("POST", "/machines/t1/requests/r1")).toBeUndefined();
    expect(operationOf("PUT", "/machines/default")).toBeUndefined();
    expect(operationOf("GET", "/machines/kinds")).toBeUndefined();
    // Nor the machine rows' helpers left from the cut: the question and its mark stay.
    expect(Object.keys(confirm).sort()).toEqual(["MachinesConfirm", "Mark"]);
  });
});
