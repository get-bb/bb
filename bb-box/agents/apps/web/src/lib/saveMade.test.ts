import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { PageMissingError } from "@bb-box/agents-client/pages";

const mocks = vi.hoisted(() => ({
  link: vi.fn(),
  saved: vi.fn(),
  deleted: vi.fn(),
}));
vi.mock("../frame", () => ({
  inFrame: () => true,
  SAVE_FRAME_KEPT_MS: 0,
  saveByLink: mocks.saved,
}));
vi.mock("../state/pages", async (original) => ({
  ...(await original<typeof import("../state/pages")>()),
  linkOf: mocks.link,
}));
vi.mock("../state/uploads", () => ({
  placeUpload: async () => ({ id: "up1", url: "https://example.test/up1" }),
  deleteUpload: mocks.deleted,
}));
vi.mock("./attachmentUploadQueue", () => ({
  uploadBytes: () => ({ done: Promise.resolve() }),
}));

const { GONE_BEFORE_SAVED, saveMade } = await import("./saveMade");

beforeEach(() => {
  vi.stubGlobal("window", {
    location: { href: "https://bb.test/apps/agents/" },
  });
  mocks.link.mockReset();
  mocks.saved.mockReset();
});

describe("saveMade in the frame", () => {
  it("saves by the upload's link", async () => {
    mocks.link.mockResolvedValue({
      url: "/open/agents/uploads/up1",
      expiresAt: 0,
    });
    await saveMade("theme.json", "application/json", "{}");
    expect(mocks.saved).toHaveBeenCalledWith(
      expect.stringContaining("/open/agents/uploads/up1"),
    );
  });

  it("says the file was gone when the backend links nothing for it", async () => {
    mocks.link.mockRejectedValue(new PageMissingError());
    await expect(
      saveMade("theme.json", "application/json", "{}"),
    ).rejects.toThrow(GONE_BEFORE_SAVED);
    expect(mocks.saved).not.toHaveBeenCalled();
  });
});
