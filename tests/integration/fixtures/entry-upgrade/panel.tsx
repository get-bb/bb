import { useState } from "react";
import { experimental_useRpcQuery, useRpc } from "@get-bb/plugin-sdk/app";
import { reads } from "./wire.mjs";

export default function Panel({ path, directory }) {
  const [result, setResult] = useState("");
  const { data } = experimental_useRpcQuery({
    contract: reads,
    method: "current",
    input: "",
  });
  const client = useRpc();
  async function lookup() {
    try {
      setResult(
        await (directory ? directory.label(path) : client.call("lookup", path)),
      );
    } catch {
      setResult("Lookup failed");
    }
  }
  return (
    <section className="p-4 space-y-3">
      <h2>Archive · {directory ? "Preview" : "V1"}</h2>
      <p>Path: {path}</p>
      <p>Stored: {data ?? "Loading…"}</p>
      <button onClick={() => void lookup()}>Find machine</button>
      {result ? <p>Machine: {result}</p> : null}
    </section>
  );
}
