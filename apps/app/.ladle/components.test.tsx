// @vitest-environment jsdom

import { ThemeState, type GlobalState } from "@ladle/react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Provider } from "./components";

afterEach(cleanup);

const globalState: GlobalState = {
  mode: "preview",
  theme: ThemeState.Light,
  action: [],
  story: "ui--button--default",
  rtl: false,
  source: false,
  control: {},
  controlInitialized: false,
  width: 0,
  hotkeys: false,
};

it("renders every story's global provider tree without missing contexts", () => {
  render(
    <Provider
      globalState={globalState}
      dispatch={() => {}}
      config={{}}
      storyMeta={undefined}
    >
      <p>story body</p>
    </Provider>,
  );
  expect(screen.getByText("story body")).toBeTruthy();
});
