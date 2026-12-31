// @vitest-environment jsdom

import { useState, type ReactNode } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { component, defineService, reactHook } from "@get-bb/plugin";
import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { usePluginId } from "./plugin-context";
import {
  PluginSlotMount,
  resetAllCrashedPluginSlotsForTest,
} from "./PluginSlotMount";
import { sharePart } from "./shared-part";

const Kit = defineService(
  "owner/kit",
  {
    Card: component<{ children?: ReactNode }>(),
    useName: reactHook<() => string>(),
  },
  { on: "app" },
) as unknown as GraphService;

const Who = () => <i>{usePluginId()}</i>;
const share = <T,>(name: string, value: T) =>
  sharePart("owner", Kit, name, value) as T;
const inReader = (children: ReactNode) =>
  render(
    <PluginSlotMount pluginId="reader" slotKind="test" slotId="test">
      {children}
    </PluginSlotMount>,
  );

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  resetAllCrashedPluginSlotsForTest();
  vi.restoreAllMocks();
});

it("runs a component as its owner, and what it is given as the plugin that uses it", () => {
  const Card = share("Card", ({ children }: { children?: ReactNode }) => (
    <section>
      <Who />
      {children}
    </section>
  ));
  const { container } = inReader(
    <Card>
      <Who />
    </Card>,
  );
  const [own, passed] = container.querySelectorAll("i");
  expect(own?.textContent).toBe("owner");
  expect(own?.closest("[data-bb-plugin]")).toHaveProperty(
    "dataset.bbPlugin",
    "owner",
  );
  expect(passed?.textContent).toBe("reader");
  expect(passed?.closest("[data-bb-plugin]")).toHaveProperty(
    "dataset.bbPlugin",
    "reader",
  );
});

it("runs a hook as its owner, also when it throws, and keeps its state", () => {
  const useName = share("useName", (broken: boolean) => {
    const [count, setCount] = useState(0);
    const id = usePluginId();
    if (broken) throw new Error("broken");
    return { name: id + count, add: () => setCount(count + 1) };
  });
  function Reader() {
    const { name, add } = useName(false);
    return <button onClick={add}>{usePluginId() + ":" + name}</button>;
  }
  const Broken = () => <b>{useName(true).name}</b>;
  const { container, getByRole } = inReader(<Reader />);
  fireEvent.click(getByRole("button"));
  expect(container.textContent).toBe("reader:owner1");
  inReader(<Broken />);
  expect(inReader(<Who />).container.textContent).not.toContain("owner");
});

it.each(["the component", "what it is given"])(
  "keeps the rest of the screen and names the right plugin when %s crashes",
  (what) => {
    const Crash = () => {
      throw new Error("crash");
    };
    const Card = share("Card", ({ children }: { children?: ReactNode }) => (
      <section>
        card
        {what === "the component" ? <Crash /> : children}
      </section>
    ));
    const { container } = inReader(
      <>
        rest
        <Card>
          <Crash />
        </Card>
      </>,
    );
    expect(container.textContent).toBe(
      what === "the component"
        ? "restplugin owner crashed"
        : "restcardplugin reader crashed",
    );
  },
);
