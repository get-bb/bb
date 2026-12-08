import { describe, expect, it } from "vitest";
import {
  classifyMachineKind,
  resolveDetectedMachineKind,
  resolveHostMachineSettings,
  type HostMachineFacts,
} from "../src/machine-kind.js";

const linuxFacts: HostMachineFacts = {
  os: {
    family: "linux",
    id: "ubuntu",
    idLike: ["debian"],
    name: "Ubuntu",
    version: "26.04",
  },
  model: null,
  chassisType: 3,
  internalBattery: false,
  virtualization: null,
  graphicalSession: true,
  serverEdition: null,
};

describe("classifyMachineKind", () => {
  it("puts cloud before laptop", () => {
    expect(
      classifyMachineKind({
        ...linuxFacts,
        internalBattery: true,
        virtualization: "kvm",
      }),
    ).toBe("cloud");
  });

  it.each([8, 9, 10, 14, 31, 32])(
    "chassis type %i is a laptop",
    (chassisType) => {
      expect(classifyMachineKind({ ...linuxFacts, chassisType })).toBe(
        "laptop",
      );
    },
  );

  it.each([17, 23, 28, 29])("chassis type %i is a server", (chassisType) => {
    expect(classifyMachineKind({ ...linuxFacts, chassisType })).toBe("server");
  });

  it("a Linux machine without a graphical session is a server, one we could not ask is a desktop", () => {
    expect(
      classifyMachineKind({ ...linuxFacts, graphicalSession: false }),
    ).toBe("server");
    expect(classifyMachineKind({ ...linuxFacts, graphicalSession: null })).toBe(
      "desktop",
    );
  });

  it("never calls a Mac a server", () => {
    expect(
      classifyMachineKind({
        ...linuxFacts,
        os: {
          family: "macos",
          id: null,
          idLike: [],
          name: "macOS",
          version: "26.6",
        },
        model: "Mac mini",
        chassisType: null,
        graphicalSession: false,
      }),
    ).toBe("desktop");
  });

  it("a MacBook is a laptop by name alone", () => {
    expect(
      classifyMachineKind({
        ...linuxFacts,
        os: {
          family: "macos",
          id: null,
          idLike: [],
          name: "macOS",
          version: "26.6",
        },
        model: "MacBook Neo",
        chassisType: null,
        internalBattery: null,
      }),
    ).toBe("laptop");
  });
});

describe("resolveDetectedMachineKind", () => {
  it("machines a provider created are cloud, hand-enrolled ones keep what they reported", () => {
    expect(
      resolveDetectedMachineKind({
        machineProviderId: "modal-sandbox",
        detectedKind: null,
      }),
    ).toBe("cloud");
    expect(
      resolveDetectedMachineKind({
        machineProviderId: "manual",
        detectedKind: "laptop",
      }),
    ).toBe("laptop");
    expect(
      resolveDetectedMachineKind({
        machineProviderId: null,
        detectedKind: null,
      }),
    ).toBeNull();
  });
});

describe("resolveHostMachineSettings", () => {
  const detected = {
    machineProviderId: null,
    detectedKind: "laptop" as const,
    kindOverride: null,
    notifyWhenOffline: null,
  };

  it("uses the detected kind and stays quiet about offline laptops by default", () => {
    expect(resolveHostMachineSettings(detected)).toEqual({
      kind: "laptop",
      detectedKind: "laptop",
      warnWhenOffline: false,
    });
  });

  it("warns about every other kind, and unknown machines, by default", () => {
    for (const kind of ["desktop", "server", "cloud", null] as const) {
      expect(
        resolveHostMachineSettings({ ...detected, detectedKind: kind })
          .warnWhenOffline,
      ).toBe(true);
    }
  });

  it("lets the kind override set both the kind and its default", () => {
    expect(
      resolveHostMachineSettings({ ...detected, kindOverride: "server" }),
    ).toEqual({
      kind: "server",
      detectedKind: "laptop",
      warnWhenOffline: true,
    });
  });

  it("lets an explicit setting win over the default", () => {
    expect(
      resolveHostMachineSettings({ ...detected, notifyWhenOffline: true })
        .warnWhenOffline,
    ).toBe(true);
    expect(
      resolveHostMachineSettings({
        ...detected,
        detectedKind: "server",
        notifyWhenOffline: false,
      }).warnWhenOffline,
    ).toBe(false);
  });

  it("reports provider-created machines as cloud unless overridden", () => {
    const sandbox = { ...detected, machineProviderId: "modal-sandbox" };
    expect(resolveHostMachineSettings(sandbox).kind).toBe("cloud");
    expect(
      resolveHostMachineSettings({ ...sandbox, kindOverride: "desktop" }).kind,
    ).toBe("desktop");
  });
});
