import { describe, expect, it } from "vitest";
import {
  classifyMachineKind,
  resolveDetectedMachineKind,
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
