import { definePlugin } from "@get-bb/plugin/server";
import { FileBrowser, FileEdits, FilePreviews } from "@get-bb/plugin/workspace";

export default definePlugin({
  inject: [FileBrowser, FileEdits, FilePreviews],
  apply(ctx) {
    const observe: unknown = Reflect.get(globalThis, "__bbTestFiles");
    if (typeof observe !== "function")
      throw Error("Missing workspace observer");
    ctx.effect(() => {
      observe({
        browse: ctx.filesBrowse,
        edits: ctx.filesEdits,
        previews: ctx.filesPreviews,
      });
    });
  },
});
