// Chromium's tests of the shell and its apps (browser-suite.ts), in a file of their own so that
// the engines run side by side.
import { afterAll } from "vitest";
import { browserSuite } from "./browser-suite.ts";
import { cleanUp } from "./platform.ts";

afterAll(cleanUp);
browserSuite("chromium");
