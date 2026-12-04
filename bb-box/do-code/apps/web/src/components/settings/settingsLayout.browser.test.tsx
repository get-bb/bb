import { describe, expect, it, vi } from "vite-plus/test";

import { scrollToSettingsTarget } from "./settingsLayout";

const PULSE = "settings-search-target-pulse";

function mount(html: string) {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  return { [Symbol.dispose]: () => container.remove() };
}

function reduceMotion(matches: boolean) {
  return vi
    .spyOn(window, "matchMedia")
    .mockReturnValue({ matches } as MediaQueryList);
}

describe("settings search targets", () => {
  it("scrolls a section's header into view, focuses the section, and pulses until blur", () => {
    using _motion = reduceMotion(false);
    using _fixture = mount(
      `<section id="providers" tabindex="-1"><h2>Providers</h2><p>Body</p></section>`,
    );
    using scrollIntoView = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    const section = document.getElementById("providers")!;

    expect(scrollToSettingsTarget("providers")).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledOnce();
    expect(scrollIntoView.mock.contexts[0]).toBe(section.querySelector("h2"));
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "center",
    });
    expect(document.activeElement).toBe(section);
    expect(section.classList.contains(PULSE)).toBe(true);

    section.blur();
    expect(section.classList.contains(PULSE)).toBe(false);
  });

  it("restarts the pulse when the same destination is chosen again", () => {
    using _motion = reduceMotion(false);
    using _fixture = mount(
      `<div id="word-wrap" tabindex="-1" class="${PULSE}"></div>`,
    );
    const target = document.getElementById("word-wrap")!;
    const observer = new MutationObserver(() => {});
    using _observer = { [Symbol.dispose]: () => observer.disconnect() };
    observer.observe(target, {
      attributeFilter: ["class"],
      attributeOldValue: true,
    });

    scrollToSettingsTarget("word-wrap");
    const previousClasses = observer
      .takeRecords()
      .map((record) => record.oldValue);
    expect(previousClasses).toEqual([PULSE, ""]);
    expect(target.classList.contains(PULSE)).toBe(true);
  });

  it("does not animate the destination when reduced motion is requested", () => {
    using _motion = reduceMotion(true);
    using _fixture = mount(`<div id="word-wrap" tabindex="-1"></div>`);
    using scrollIntoView = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    const target = document.getElementById("word-wrap")!;

    expect(scrollToSettingsTarget("word-wrap")).toBe(true);
    expect(scrollIntoView.mock.contexts[0]).toBe(target);
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: "auto",
      block: "center",
    });
    expect(document.activeElement).toBe(target);
    expect(target.classList.contains(PULSE)).toBe(false);
  });

  it("leaves not-yet-mounted destinations to their mount lifecycle", () => {
    expect(scrollToSettingsTarget("archive")).toBe(false);
  });
});
