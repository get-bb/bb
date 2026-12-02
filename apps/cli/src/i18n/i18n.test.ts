import { Command } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import {
  hasLocaleArg,
  localizeCommanderErrorText,
  localizeHelpText,
  localizeProgram,
  normalizeLocale,
  resolveLocale,
  setLocale,
  t,
  translateDescription,
} from "./index.js";

afterEach(() => {
  setLocale("en");
});

describe("normalizeLocale", () => {
  it("maps POSIX and BCP 47 locale names to a supported locale", () => {
    expect(normalizeLocale("ja")).toBe("ja");
    expect(normalizeLocale("ja_JP.UTF-8")).toBe("ja");
    expect(normalizeLocale("ja-JP")).toBe("ja");
    expect(normalizeLocale("en_US.UTF-8")).toBe("en");
    expect(normalizeLocale("en-GB")).toBe("en");
  });

  it("returns null for unsupported or missing locales", () => {
    expect(normalizeLocale(undefined)).toBeNull();
    expect(normalizeLocale("")).toBeNull();
    expect(normalizeLocale("C")).toBeNull();
    expect(normalizeLocale("fr_FR.UTF-8")).toBeNull();
  });
});

describe("resolveLocale", () => {
  it("prefers --lang over environment variables", () => {
    expect(
      resolveLocale({
        argv: ["--lang", "ja", "status"],
        env: { LANG: "en_US.UTF-8" },
      }),
    ).toBe("ja");
    expect(
      resolveLocale({
        argv: ["--lang=ja", "status"],
        env: { LANG: "en_US.UTF-8" },
      }),
    ).toBe("ja");
    expect(
      resolveLocale({
        argv: ["--lang=en", "status"],
        env: { LANG: "ja_JP.UTF-8" },
      }),
    ).toBe("en");
  });

  it("falls back to BB_LANG, then LC_ALL, LC_MESSAGES, and LANG", () => {
    expect(
      resolveLocale({
        argv: [],
        env: { BB_LANG: "ja", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
      }),
    ).toBe("ja");
    expect(
      resolveLocale({
        argv: [],
        env: { LC_ALL: "ja_JP.UTF-8", LANG: "en_US.UTF-8" },
      }),
    ).toBe("ja");
    expect(
      resolveLocale({ argv: [], env: { LC_MESSAGES: "ja_JP", LANG: "en_US" } }),
    ).toBe("ja");
    expect(resolveLocale({ argv: [], env: { LANG: "ja_JP.UTF-8" } })).toBe(
      "ja",
    );
  });

  it("defaults to English and ignores flags after the terminator", () => {
    expect(resolveLocale({ argv: [], env: {} })).toBe("en");
    expect(
      resolveLocale({
        argv: ["--", "--lang", "ja"],
        env: { LANG: "en_US.UTF-8" },
      }),
    ).toBe("en");
  });
});

describe("hasLocaleArg", () => {
  it("detects --lang in both forms and ignores it after the terminator", () => {
    expect(hasLocaleArg(["--lang", "ja", "status"])).toBe(true);
    expect(hasLocaleArg(["--lang=ja", "status"])).toBe(true);
    expect(hasLocaleArg(["status", "--", "--lang", "ja"])).toBe(false);
    expect(hasLocaleArg(["status"])).toBe(false);
  });
});

describe("t", () => {
  it("returns English messages by default", () => {
    setLocale("en");
    expect(t("cli.description")).toBe("BB CLI - manage your AI coding agents");
    expect(t("hint.usage", { usage: "bb status" })).toBe("Usage: bb status");
  });

  it("returns Japanese messages and interpolates variables", () => {
    setLocale("ja");
    expect(t("status.thread", { id: "th_123" })).toBe("スレッド：th_123");
    expect(t("hint.didYouMeanCommand", { suggestion: "bb status" })).toBe(
      "もしかして：bb status？",
    );
  });
});

describe("translateDescription", () => {
  it("translates known descriptions only in Japanese", () => {
    setLocale("ja");
    expect(translateDescription("Show current context")).toBe(
      "現在のコンテキストを表示",
    );
    expect(translateDescription("Untranslated description")).toBe(
      "Untranslated description",
    );
    setLocale("en");
    expect(translateDescription("Show current context")).toBe(
      "Show current context",
    );
  });
});

describe("localizeProgram", () => {
  function buildProgram(): Command {
    const program = new Command().name("bb").description("Manage threads");
    program
      .command("status")
      .description("Show current context")
      .option("--json", "Print machine-readable JSON output");
    return program;
  }

  it("translates command and option descriptions in Japanese", () => {
    setLocale("ja");
    const program = buildProgram();
    localizeProgram(program);
    expect(program.description()).toBe("スレッドの管理");
    const status = program.commands[0];
    expect(status.description()).toBe("現在のコンテキストを表示");
    expect(status.options[0].description).toBe("機械可読なJSONを出力");
  });

  it("leaves the command tree untouched in English", () => {
    setLocale("en");
    const program = buildProgram();
    localizeProgram(program);
    expect(program.description()).toBe("Manage threads");
    expect(program.commands[0].description()).toBe("Show current context");
    expect(program.commands[0].options[0].description).toBe(
      "Print machine-readable JSON output",
    );
  });
});

describe("localizeHelpText", () => {
  it("translates help section labels and built-in options in Japanese", () => {
    setLocale("ja");
    const help = [
      "Usage: bb [options] [command]",
      "",
      "Options:",
      "  -h, --help  display help for command",
      "  -V, --version  output the version number",
      "",
      "Commands:",
      "  status  Show current context",
    ].join("\n");
    const localized = localizeHelpText(help);
    expect(localized).toContain("使用方法: bb");
    expect(localized).toContain("オプション:");
    expect(localized).toContain("コマンドのヘルプを表示");
    expect(localized).toContain("バージョン番号を出力");
    expect(localized).toContain("コマンド:");
  });

  it("returns the input unchanged in English", () => {
    setLocale("en");
    const help =
      "Usage: bb\n\nOptions:\n  -h, --help  display help for command";
    expect(localizeHelpText(help)).toBe(help);
  });
});

describe("localizeCommanderErrorText", () => {
  it("translates commander errors in Japanese", () => {
    setLocale("ja");
    expect(localizeCommanderErrorText("error: unknown command 'foo'")).toBe(
      "エラー: 不明なコマンド 'foo'",
    );
    expect(
      localizeCommanderErrorText(
        "error: unknown option '--bar' (add --help for additional information)",
      ),
    ).toBe(
      "エラー: 不明なオプション '--bar' （詳細は --help を参照してください）",
    );
  });

  it("returns the input unchanged in English", () => {
    setLocale("en");
    const text = "error: unknown command 'foo'";
    expect(localizeCommanderErrorText(text)).toBe(text);
  });
});
