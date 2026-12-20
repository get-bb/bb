import { testFactory } from "@get-bb/plugin-sdk/next";
import { z } from "zod";

export async function loadCheckoutPlugin() {
  const module = z
    .object({
      default: z.custom<Parameters<typeof testFactory>[0]>(
        (value) =>
          typeof value === "object" &&
          value !== null &&
          "apiVersion" in value &&
          value.apiVersion === "context-preview.1" &&
          "apply" in value &&
          typeof value.apply === "function",
      ),
    })
    .parse(
      await import(
        new URL(
          "../../../../plugins/environment-project-checkout/server.ts",
          import.meta.url,
        ).href
      ),
    );
  return testFactory(module.default);
}
