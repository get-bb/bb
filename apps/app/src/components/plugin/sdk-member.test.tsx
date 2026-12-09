// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { PluginSlotMount } from "./PluginSlotMount";
import { sdkMember } from "./sdk-member";

vi.unmock("react");
vi.unmock("@/lib/define-split");

afterEach(() => {
  cleanup();
});

function heldMember<P extends object>(
  id: string,
  View: ComponentType<P>,
  mountWhen?: (props: P) => boolean,
) {
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const load = vi.fn(async () => {
    await held;
    return View;
  });
  const Member = sdkMember<P>({
    id,
    load,
    ...(mountWhen === undefined ? {} : { mountWhen }),
  });
  return { Member, load, finish };
}

function Slot({ children }: { children: React.ReactNode }) {
  return (
    <PluginSlotMount pluginId="example" slotKind="navPanel" slotId="page">
      {children}
    </PluginSlotMount>
  );
}

it("holds a revealing slot until the member loads so the page appears whole", async () => {
  const { Member, finish } = heldMember("reveal-whole", () => (
    <p>Model picker</p>
  ));
  render(
    <Slot>
      <h1>Automation</h1>
      <Member />
    </Slot>,
  );
  await act(async () => {});
  expect(screen.queryByText("Automation")).toBeNull();
  expect(screen.queryByText("Model picker")).toBeNull();

  await act(async () => finish());

  expect(await screen.findByText("Automation")).toBeTruthy();
  expect(screen.getByText("Model picker")).toBeTruthy();
});

it("keeps visible slot content on screen while a member rendered later loads", async () => {
  const { Member, finish } = heldMember("after-reveal", () => (
    <p>Follow-up composer</p>
  ));
  const view = render(
    <Slot>
      <h1>Bulk reply</h1>
    </Slot>,
  );
  expect(screen.getByText("Bulk reply")).toBeTruthy();

  view.rerender(
    <Slot>
      <h1>Bulk reply</h1>
      <Member />
    </Slot>,
  );
  await act(async () => {});
  expect(screen.getByText("Bulk reply")).toBeTruthy();
  expect(screen.queryByText("Follow-up composer")).toBeNull();

  await act(async () => finish());

  expect(await screen.findByText("Follow-up composer")).toBeTruthy();
  expect(screen.getByText("Bulk reply")).toBeTruthy();
});

it("neither loads nor holds the slot while mountWhen is false", async () => {
  const { Member, load } = heldMember<{ open: boolean }>(
    "closed-lightbox",
    () => <p>Lightbox</p>,
    ({ open }) => open,
  );
  render(
    <Slot>
      <p>Attachments</p>
      <Member open={false} />
    </Slot>,
  );
  await act(async () => {});

  expect(screen.getByText("Attachments")).toBeTruthy();
  expect(load).not.toHaveBeenCalled();
});
