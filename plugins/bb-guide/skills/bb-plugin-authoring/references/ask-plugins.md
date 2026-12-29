# Ask other plugins with a hook

A `hook` is a question that your plugin asks and other plugins answer with
`ctx.on`. bb asks them in install order. You pick how the answers count:

| Call        | Who is asked            | What you get                              |
| ----------- | ----------------------- | ----------------------------------------- |
| `serial`    | one after another       | the first answer that isn't null          |
| `parallel`  | all at once             | every answer, in install order            |
| `waterfall` | each one wraps the next | what the first one returns                |
| `listeners` | the ones you call       | a function for each, with its `plugin` ID |

```ts
import { defineService, hook } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { z } from "zod";

export const Pages = defineService("pages", {
  findTitle: hook({ input: z.string(), output: z.string().nullable() }),
  render: hook({ waterfall: true, input: z.string(), output: z.string() }),
});

export const owner = definePlugin({
  provides: [Pages],
  apply(ctx) {
    const pages = ctx.provide(Pages, {});
    async function draw(url: string) {
      const title = (await pages.serial("findTitle", url)) ?? url;
      return pages.waterfall("render", url, () => `<h1>${title}</h1>`);
    }
    ctx.effect(() => {
      void draw("https://example.com").then((page) => ctx.log.info(page));
    });
  },
});

export const other = definePlugin({
  inject: [Pages],
  apply(ctx) {
    ctx.on("pages/findTitle", (url) => (url.endsWith(".pdf") ? "PDF" : null));
    ctx.on("pages/render", async (_, next) => `<main>${await next()}</main>`);
  },
});
```

- `serial` stops at `false` and `0` too. Only null and undefined mean "ask the
  next one", so let the output be null.
- With `waterfall: true` a listener gets `next`. It can change what `next()`
  returns, or answer without calling it. It may call it once.
- When a listener throws, `serial` and `waterfall` stop with that error.
  `parallel` waits for the others, then throws an `AggregateError`.
- To go on after an error, to stop waiting after a while, or to know who said
  what, loop over `listeners`.
- bb checks each answer against the hook's `output`.
- `ctx.once` is `ctx.on` for the first time only. `ctx.on` returns a function
  that stops listening.
