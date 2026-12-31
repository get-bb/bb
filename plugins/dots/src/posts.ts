import { z } from "zod";
import { readArticle } from "./article";
import { emoji, postImage, postLink, type Post } from "../contract";

const label = z.string().trim().min(1).max(2000);
const optionalLabel = label.nullish().catch(null);
const image = z
  .object({
    thumbnail_url: postImage.nullish().catch(null),
    content_url: postImage.nullish().catch(null),
  })
  .transform((x) => x.thumbnail_url ?? x.content_url ?? null)
  .catch(null);
const group = z.object({
  items: z
    .array(
      z.object({
        title: label,
        description: optionalLabel,
        subtitle: optionalLabel,
        emoji: emoji.nullish().catch(null),
      }),
    )
    .min(1)
    .max(50),
  images: z
    .array(
      z
        .object({ images: z.array(image) })
        .nullable()
        .catch(null),
    )
    .nullish()
    .catch(null),
});
const article = z.object({ title: label, subtitle: optionalLabel, image });
const result = z.object({
  componentName: z.string(),
  status: z.literal("resolved"),
  state: z.unknown(),
});
const message = z
  .object({
    content: z
      .object({ parts: z.array(z.string()).max(20) })
      .nullish()
      .catch(null),
    metadata: z.object({
      model_dil_v2: z.object({
        fallbackMarkdown: z.string().max(120000).nullish().catch(null),
        appData: z.object({
          opGenui: z.object({
            componentResults: z.record(
              z.string(),
              result.nullable().catch(null),
            ),
          }),
        }),
      }),
    }),
  })
  .nullable()
  .catch(null);
const shared = z.object({
  type: z.literal("post"),
  title: optionalLabel,
  summary: optionalLabel,
  url: postLink.nullish().catch(null),
  thumbnail_url: postImage.nullish().catch(null),
  messages: z.array(message).nullish().catch(null),
});

export function readPost(input: unknown): Post[] {
  const parsed = shared.safeParse(input);
  if (!parsed.success) return [];
  const { messages, url, title, summary, thumbnail_url } = parsed.data;
  const posts: Post[] = [];
  for (const msg of messages ?? []) {
    if (!msg) continue;
    let hasPreview = false;
    for (const component of Object.values(
      msg.metadata.model_dil_v2.appData.opGenui.componentResults,
    )) {
      if (!component) continue;
      const { componentName, state } = component;
      if (componentName === "DotCarousel" || componentName === "DotList") {
        const data = group.safeParse(state);
        if (!data.success) continue;
        const { items, images } = data.data;
        posts.push({
          kind: componentName === "DotCarousel" ? "carousel" : "list",
          items: items.map((item, i) => ({
            title: item.title,
            detail: item.subtitle ?? item.description ?? null,
            emoji: item.emoji ?? null,
            image: images?.[i]?.images[0] ?? null,
          })),
        });
      } else if (componentName === "ArticlePreview" && !hasPreview) {
        const data = article.safeParse(state);
        if (data.success) {
          hasPreview = true;
          posts.push({
            kind: "article",
            title: data.data.title,
            subtitle: data.data.subtitle ?? null,
            image: data.data.image,
            url: url ?? null,
            blocks: readArticle(
              msg.metadata.model_dil_v2.fallbackMarkdown,
              msg.content?.parts.join("\n"),
            ),
          });
        }
      }
    }
  }
  if (!posts.length && (title || url))
    posts.push({
      kind: "article",
      title: title ?? "View in ChatGPT",
      subtitle: summary ?? null,
      image: thumbnail_url ?? null,
      url: url ?? null,
    });
  return posts;
}

export function postText(post: Post) {
  return post.kind === "article"
    ? [post.title, post.subtitle].filter(Boolean).join("\n")
    : post.items
        .map((item) => [item.title, item.detail].filter(Boolean).join(" — "))
        .join("\n");
}
