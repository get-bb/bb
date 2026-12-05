import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ClientSettingsSchema, ClientSettingsPatch } from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);

describe("ClientSettings rich text composer", () => {
  it("keeps math opt-in and preserves its preference through patches and persistence", () => {
    expect(decodeClientSettings({}).mathRenderingEnabled).toBe(false);
    for (const mathRenderingEnabled of [true, false]) {
      const preference = { mathRenderingEnabled };
      expect(decodeClientSettingsPatch(preference)).toEqual(preference);
      expect(
        encodeClientSettings(decodeClientSettings(preference)),
      ).toMatchObject(preference);
    }
    expect(() =>
      decodeClientSettingsPatch({ mathRenderingEnabled: "yes" }),
    ).toThrow();
  });
  it("enables rich text for new and existing settings without a saved preference", () => {
    expect(decodeClientSettings({}).composerRichTextEnabled).toBe(true);
    expect(
      decodeClientSettings({ sendShortcut: "mod-enter" })
        .composerRichTextEnabled,
    ).toBe(true);
  });

  it("preserves an explicit opt-out through patches and persistence", () => {
    const preference = { composerRichTextEnabled: false };
    expect(decodeClientSettingsPatch(preference)).toEqual(preference);
    expect(
      encodeClientSettings(decodeClientSettings(preference)),
    ).toMatchObject(preference);
  });
});

describe("ClientSettings notifications", () => {
  it("requires opt-in when existing settings omit notification preferences", () => {
    expect(decodeClientSettings({}).notificationMode).toBe("off");
    expect(decodeClientSettings({}).inAppNotificationsEnabled).toBe(false);
    expect(decodeClientSettingsPatch({})).not.toHaveProperty(
      "inAppNotificationsEnabled",
    );
    expect(decodeClientSettingsPatch({})).not.toHaveProperty(
      "notificationMode",
    );
  });

  it.each([true, false])(
    "round-trips in-app notifications set to %s",
    (inAppNotificationsEnabled) => {
      const settings = decodeClientSettings({ inAppNotificationsEnabled });
      expect(encodeClientSettings(settings).inAppNotificationsEnabled).toBe(
        inAppNotificationsEnabled,
      );
      expect(
        decodeClientSettingsPatch({ inAppNotificationsEnabled })
          .inAppNotificationsEnabled,
      ).toBe(inAppNotificationsEnabled);
    },
  );

  it.each(["true", 1, null])(
    "rejects an invalid in-app notification preference %s",
    (inAppNotificationsEnabled) => {
      expect(() =>
        decodeClientSettings({ inAppNotificationsEnabled }),
      ).toThrow();
      expect(() =>
        decodeClientSettingsPatch({ inAppNotificationsEnabled }),
      ).toThrow();
    },
  );

  it.each(["off", "notifications", "sound", "notifications-and-sound"])(
    "round-trips the %s mode",
    (notificationMode) => {
      const settings = decodeClientSettings({ notificationMode });
      expect(encodeClientSettings(settings).notificationMode).toBe(
        notificationMode,
      );
      expect(
        decodeClientSettingsPatch({ notificationMode }).notificationMode,
      ).toBe(notificationMode);
    },
  );

  it.each(["always", true, null])(
    "rejects unsupported notification mode %s",
    (notificationMode) => {
      expect(() => decodeClientSettings({ notificationMode })).toThrow();
      expect(() => decodeClientSettingsPatch({ notificationMode })).toThrow();
    },
  );
});

describe("ClientSettings default diff file state", () => {
  it("keeps files collapsed when existing settings omit the preference", () => {
    expect(decodeClientSettings({}).diffFilesCollapsed).toBe(true);
  });

  it.each([true, false])(
    "preserves a saved collapsed preference of %s",
    (diffFilesCollapsed) => {
      const settings = decodeClientSettings({ diffFilesCollapsed });
      expect(encodeClientSettings(settings).diffFilesCollapsed).toBe(
        diffFilesCollapsed,
      );
      expect(
        decodeClientSettingsPatch({ diffFilesCollapsed }).diffFilesCollapsed,
      ).toBe(diffFilesCollapsed);
    },
  );
});

describe("ClientSettings diff colors", () => {
  it("keeps red and green for existing settings without a saved palette", () => {
    expect(decodeClientSettings({}).diffColorScheme).toBe("red-green");
  });

  it.each(["red-green", "blue-orange"])(
    "round-trips the %s palette",
    (diffColorScheme) => {
      const settings = decodeClientSettings({ diffColorScheme });
      expect(encodeClientSettings(settings).diffColorScheme).toBe(
        diffColorScheme,
      );
      expect(
        decodeClientSettingsPatch({ diffColorScheme }).diffColorScheme,
      ).toBe(diffColorScheme);
    },
  );

  it("rejects unsupported palettes", () => {
    expect(() =>
      decodeClientSettings({ diffColorScheme: "purple-yellow" }),
    ).toThrow();
    expect(() =>
      decodeClientSettingsPatch({ diffColorScheme: "purple-yellow" }),
    ).toThrow();
  });
});

describe("ClientSettings chat backdrop", () => {
  it("defaults to none, BB's flat canvas", () => {
    expect(decodeClientSettings({}).chatBackdrop).toBe("none");
  });

  it.each(["threads", "mesh", "aurora", "smoke", "contours", "none"])(
    "round-trips the %s backdrop",
    (chatBackdrop) => {
      const settings = decodeClientSettings({ chatBackdrop });
      expect(encodeClientSettings(settings).chatBackdrop).toBe(chatBackdrop);
      expect(decodeClientSettingsPatch({ chatBackdrop }).chatBackdrop).toBe(
        chatBackdrop,
      );
    },
  );

  it("rejects an unknown backdrop", () => {
    expect(() => decodeClientSettings({ chatBackdrop: "plaid" })).toThrow();
  });
});

describe("ClientSettings chat width", () => {
  it("keeps the comfortable width for existing settings without a saved width", () => {
    expect(decodeClientSettings({}).chatWidth).toBe("comfortable");
  });

  it.each(["comfortable", "wide", "full"])(
    "round-trips the %s width",
    (chatWidth) => {
      const settings = decodeClientSettings({ chatWidth });
      expect(encodeClientSettings(settings).chatWidth).toBe(chatWidth);
      expect(decodeClientSettingsPatch({ chatWidth }).chatWidth).toBe(
        chatWidth,
      );
    },
  );

  it("rejects unsupported widths", () => {
    expect(() => decodeClientSettings({ chatWidth: "huge" })).toThrow();
    expect(() => decodeClientSettingsPatch({ chatWidth: "huge" })).toThrow();
  });
});

describe("ClientSettings load balancing", () => {
  it("requires opt-in when settings are new or omit load balancing", () => {
    expect(decodeClientSettings({}).loadBalancingEnabled).toBe(false);
    expect(
      decodeClientSettings({ loadBalancingWeights: {} }).loadBalancingEnabled,
    ).toBe(false);
  });

  it.each([true, false])(
    "preserves a saved choice of %s",
    (loadBalancingEnabled) => {
      const settings = decodeClientSettings({ loadBalancingEnabled });
      expect(encodeClientSettings(settings).loadBalancingEnabled).toBe(
        loadBalancingEnabled,
      );
      expect(
        decodeClientSettingsPatch({ loadBalancingEnabled })
          .loadBalancingEnabled,
      ).toBe(loadBalancingEnabled);
    },
  );
});

describe("ClientSettings composer context strip", () => {
  it("defaults to draft-only and accepts a persistent strip preference", () => {
    expect(decodeClientSettings({}).persistComposerContextStrip).toBe(false);
    expect(
      decodeClientSettingsPatch({ persistComposerContextStrip: true })
        .persistComposerContextStrip,
    ).toBe(true);
  });
});

describe("ClientSettings word wrap", () => {
  it("defaults word wrap on", () => {
    expect(decodeClientSettings({}).wordWrap).toBe(true);
  });

  it("ignores obsolete wrapping preferences", () => {
    const decoded = decodeClientSettings({
      chatWordWrap: false,
      diffWordWrap: false,
    });

    expect(decoded.wordWrap).toBe(true);
    expect(decoded).not.toHaveProperty("chatWordWrap");
    expect(decoded).not.toHaveProperty("diffWordWrap");
  });
});

describe("ClientSettings window capture", () => {
  it("defaults capture off while keeping its feedback enabled", () => {
    const settings = decodeClientSettings({});

    expect(settings.snapShotEnabled).toBe(false);
    expect(settings.snapShotIncludeAccessibility).toBe(true);
    expect(settings.snapShotShortcut).toEqual({ kind: "both-shift-keys" });
    expect(settings.snapShotPlaySound).toBe(true);
    expect(settings.snapShotSound).toBe("soft-pop");
    expect(settings.snapShotFlash).toBe(true);
    expect(settings.snapShotAnimations).toBe(true);
  });

  it("accepts capture preference updates", () => {
    expect(
      decodeClientSettingsPatch({
        snapShotEnabled: true,
        snapShotIncludeAccessibility: false,
        snapShotShortcut: {
          key: "w",
          metaKey: false,
          ctrlKey: false,
          shiftKey: true,
          altKey: true,
          modKey: false,
        },
        snapShotPlaySound: false,
        snapShotSound: "camera-shutter",
        snapShotFlash: false,
        snapShotAnimations: false,
      }),
    ).toEqual({
      snapShotEnabled: true,
      snapShotIncludeAccessibility: false,
      snapShotShortcut: {
        key: "w",
        metaKey: false,
        ctrlKey: false,
        shiftKey: true,
        altKey: true,
        modKey: false,
      },
      snapShotPlaySound: false,
      snapShotSound: "camera-shutter",
      snapShotFlash: false,
      snapShotAnimations: false,
    });
  });

  it("rejects unknown capture sounds", () => {
    expect(() =>
      decodeClientSettingsPatch({ snapShotSound: "doorbell" }),
    ).toThrow();
  });

  it("accepts modifier pair shortcuts", () => {
    expect(
      decodeClientSettingsPatch({
        snapShotShortcut: { kind: "modifier-pair", modifier: "meta" },
      }),
    ).toEqual({
      snapShotShortcut: { kind: "modifier-pair", modifier: "meta" },
    });
    expect(() =>
      decodeClientSettingsPatch({
        snapShotShortcut: { kind: "modifier-pair", modifier: "hyper" },
      }),
    ).toThrow();
  });

  it("rejects a capture shortcut with no modifier", () => {
    expect(() =>
      decodeClientSettingsPatch({
        snapShotShortcut: {
          key: "w",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          modKey: false,
        },
      }),
    ).toThrow();
  });
});

describe("ClientSettings proactive panels", () => {
  it("is opt-in and accepts client-local updates", () => {
    expect(decodeClientSettings({}).proactivePanelsEnabled).toBe(false);
    expect(
      decodeClientSettingsPatch({ proactivePanelsEnabled: true })
        .proactivePanelsEnabled,
    ).toBe(true);
  });
});

describe("ClientSettings quit confirmation", () => {
  it("defaults to hold", () => {
    expect(decodeClientSettings({}).confirmQuit).toBe("hold");
  });

  it.each(["direct", "hold", "double-click"] as const)(
    "accepts the %s mode",
    (mode) => {
      expect(decodeClientSettings({ confirmQuit: mode }).confirmQuit).toBe(
        mode,
      );
      expect(decodeClientSettingsPatch({ confirmQuit: mode }).confirmQuit).toBe(
        mode,
      );
    },
  );

  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });

  it("rejects legacy booleans at the patch boundary", () => {
    expect(() => decodeClientSettingsPatch({ confirmQuit: true })).toThrow();
  });
});

describe("ClientSettings browser recording frame rate", () => {
  it("defaults to 30 fps", () => {
    expect(decodeClientSettings({}).browserRecordingFrameRate).toBe(30);
  });

  it.each([30, 60])("accepts a supported frame rate: %s", (frameRate) => {
    expect(
      decodeClientSettings({ browserRecordingFrameRate: frameRate })
        .browserRecordingFrameRate,
    ).toBe(frameRate);
    expect(
      decodeClientSettingsPatch({ browserRecordingFrameRate: frameRate })
        .browserRecordingFrameRate,
    ).toBe(frameRate);
  });

  it.each([24, 59, 120])(
    "rejects an unsupported frame rate: %s",
    (frameRate) => {
      expect(() =>
        decodeClientSettings({ browserRecordingFrameRate: frameRate }),
      ).toThrow();
      expect(() =>
        decodeClientSettingsPatch({ browserRecordingFrameRate: frameRate }),
      ).toThrow();
    },
  );
});

describe("ClientSettings recording input overlays", () => {
  it("defaults both overlays off and accepts independent opt-ins", () => {
    const settings = decodeClientSettings({});
    expect(settings.browserRecordingShowKeyPresses).toBe(false);
    expect(settings.browserRecordingShowMousePresses).toBe(false);
    expect(
      decodeClientSettingsPatch({
        browserRecordingShowKeyPresses: true,
        browserRecordingShowMousePresses: false,
      }),
    ).toMatchObject({
      browserRecordingShowKeyPresses: true,
      browserRecordingShowMousePresses: false,
    });
  });
});

describe("ClientSettings removed glass opacity", () => {
  it("still decodes settings stored while the glass look had an opacity setting", () => {
    const decoded = decodeClientSettings({
      glassOpacity: 60,
      glassOpacityByTheme: { system: 90 },
    });
    expect("glassOpacity" in decoded).toBe(false);
    expect("glassOpacityByTheme" in decoded).toBe(false);
  });
});

describe("ClientSettings appearance contrast", () => {
  it("defaults to the theme's original contrast", () => {
    expect(decodeClientSettings({}).appearanceContrast).toBe(100);
  });

  it.each([49, 201, 92.5])(
    "rejects an invalid appearance contrast: %s",
    (value) => {
      expect(() =>
        decodeClientSettings({ appearanceContrast: value }),
      ).toThrow();
      expect(() =>
        decodeClientSettingsPatch({ appearanceContrast: value }),
      ).toThrow();
    },
  );

  it.each([50, 200])("accepts an appearance contrast in range: %s", (value) => {
    expect(
      decodeClientSettings({ appearanceContrast: value }).appearanceContrast,
    ).toBe(value);
    expect(
      decodeClientSettingsPatch({ appearanceContrast: value })
        .appearanceContrast,
    ).toBe(value);
  });
});

describe("ClientSettings panel animations", () => {
  it("defaults to instant changes", () => {
    expect(decodeClientSettings({}).panelAnimationDurationMs).toBe(0);
  });

  it.each([0, 400])("accepts a panel animation duration: %s", (value) => {
    expect(
      decodeClientSettingsPatch({ panelAnimationDurationMs: value }),
    ).toEqual({
      panelAnimationDurationMs: value,
    });
  });

  it.each([-1, 401, 150.5])(
    "rejects an invalid panel animation duration: %s",
    (value) => {
      expect(() =>
        decodeClientSettingsPatch({ panelAnimationDurationMs: value }),
      ).toThrow();
    },
  );
});

describe("ClientSettings environment identification", () => {
  it("defaults to artwork and accepts each presentation mode", () => {
    expect(decodeClientSettings({}).environmentIdentificationMode).toBe(
      "artwork",
    );

    for (const mode of ["artwork", "pill", "none"] as const) {
      expect(
        decodeClientSettingsPatch({ environmentIdentificationMode: mode })
          .environmentIdentificationMode,
      ).toBe(mode);
    }
  });

  it("rejects unsupported presentation modes", () => {
    expect(() =>
      decodeClientSettings({ environmentIdentificationMode: "badge" }),
    ).toThrow();
    expect(() =>
      decodeClientSettingsPatch({ environmentIdentificationMode: "badge" }),
    ).toThrow();
  });
});

describe("ClientSettings sidebar", () => {
  it("defaults to the current sidebar", () => {
    expect(decodeClientSettings({}).legacySidebarEnabled).toBe(false);
  });

  it("drops the retired sidebar v2 beta keys, resetting everyone to the default", () => {
    const decoded = decodeClientSettings({
      sidebarV2Enabled: false,
      sidebarV2ConfiguredByUser: true,
    });
    expect(decoded.legacySidebarEnabled).toBe(false);
    expect(decoded).not.toHaveProperty("sidebarV2Enabled");
    expect(decoded).not.toHaveProperty("sidebarV2ConfiguredByUser");
  });

  it("drops the retired compact sidebar keys for users who opted in", () => {
    const stored = {
      compactSidebarEnabled: true,
      sidebarCompactThreadRows: true,
    };
    const decoded = decodeClientSettings(stored);
    expect(decoded).not.toHaveProperty("compactSidebarEnabled");
    expect(decoded).not.toHaveProperty("sidebarCompactThreadRows");
    expect(decodeClientSettingsPatch(stored)).toEqual({});
  });

  it("preserves an explicit legacy sidebar opt-in", () => {
    expect(
      decodeClientSettings({ legacySidebarEnabled: true }).legacySidebarEnabled,
    ).toBe(true);
    expect(
      decodeClientSettingsPatch({ legacySidebarEnabled: true })
        .legacySidebarEnabled,
    ).toBe(true);
  });

  it("keeps unpin confirmation opt-in and patchable", () => {
    expect(decodeClientSettings({}).confirmThreadUnpin).toBe(false);
    expect(
      decodeClientSettingsPatch({ confirmThreadUnpin: true })
        .confirmThreadUnpin,
    ).toBe(true);
    expect(() =>
      decodeClientSettingsPatch({ confirmThreadUnpin: "yes" }),
    ).toThrow();
  });
});

describe("ClientSettings context window meter", () => {
  it("defaults off and preserves an explicit legacy opt-in", () => {
    expect(decodeClientSettings({}).contextWindowMeterEnabled).toBe(false);
    expect(
      decodeClientSettings({ contextWindowMeterEnabled: true })
        .contextWindowMeterEnabled,
    ).toBe(true);
    expect(
      decodeClientSettingsPatch({ contextWindowMeterEnabled: true })
        .contextWindowMeterEnabled,
    ).toBe(true);
  });
});

describe("ClientSettings send shortcut", () => {
  it("defaults to Enter and validates the supported choices", () => {
    expect(decodeClientSettings({}).sendShortcut).toBe("enter");
    for (const sendShortcut of ["enter", "mod-enter-multiline", "mod-enter"]) {
      expect(decodeClientSettings({ sendShortcut }).sendShortcut).toBe(
        sendShortcut,
      );
      expect(decodeClientSettingsPatch({ sendShortcut }).sendShortcut).toBe(
        sendShortcut,
      );
    }
    expect(() =>
      decodeClientSettingsPatch({ sendShortcut: "invalid" }),
    ).toThrow();
  });
});

describe("ServerSettings follow-up behavior", () => {
  it("is no longer a client setting", () => {
    expect(
      "followUpBehavior" in decodeClientSettings({ followUpBehavior: "queue" }),
    ).toBe(false);
  });
});

describe("ClientSettings composer collapse", () => {
  it("collapses on scroll by default and accepts opting out", () => {
    expect(decodeClientSettings({}).composerCollapseOnScroll).toBe(true);
    expect(
      decodeClientSettingsPatch({ composerCollapseOnScroll: false })
        .composerCollapseOnScroll,
    ).toBe(false);
  });

  it("drops the retired blur trigger key", () => {
    const decoded = decodeClientSettings({ composerCollapseOnBlur: false });
    expect(decoded.composerCollapseOnScroll).toBe(true);
    expect(decoded).not.toHaveProperty("composerCollapseOnBlur");
  });
});

describe("ClientSettings pull request merge methods", () => {
  it("defaults to no project overrides and accepts supported methods", () => {
    expect(decodeClientSettings({}).pullRequestMergeMethodOverrides).toEqual(
      {},
    );
    expect(
      decodeClientSettingsPatch({
        pullRequestMergeMethodOverrides: { project: "squash" },
      }).pullRequestMergeMethodOverrides,
    ).toEqual({ project: "squash" });
  });

  it("rejects unsupported project merge methods", () => {
    expect(() =>
      decodeClientSettingsPatch({
        pullRequestMergeMethodOverrides: { project: "fast-forward" },
      }),
    ).toThrow();
  });
});
