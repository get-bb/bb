import type { ComposerAttachment } from "@get-bb/plugin/ui";
import { Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { imageLabelsByPath } from "../attachments";
import type { MentionTarget } from "./composer-mentions";
import {
  parsePromptEditorMentionAttrs,
  type PromptEditorMentionAttrs,
} from "./prompt-editor-serialization";

type AttachmentMention = Extract<MentionTarget, { kind: "attachment" }>;

const UPLOADING_PATH_PREFIX = "uploading:";
const IMAGE_LABEL = /^Image \d+$/u;

function pillAttrs(mention: AttachmentMention): PromptEditorMentionAttrs {
  return { mention, serializedText: `@${mention.label}` };
}

function attachmentPills(
  doc: ProseMirrorNode,
): { position: number; mention: AttachmentMention }[] {
  const pills: { position: number; mention: AttachmentMention }[] = [];
  doc.descendants((node, position) => {
    if (node.type.name !== "mention") return;
    const mention = parsePromptEditorMentionAttrs(node.attrs)?.mention;
    if (mention?.kind === "attachment") pills.push({ position, mention });
  });
  return pills;
}

function deletePill(tr: Transaction, position: number): void {
  const end = position + 1;
  const { nodeBefore } = tr.doc.resolve(position);
  const { nodeAfter } = tr.doc.resolve(end);
  const leavesDoubleSpace =
    nodeAfter?.isText === true &&
    nodeAfter.text?.startsWith(" ") === true &&
    (nodeBefore === null ||
      nodeBefore.type.name === "hardBreak" ||
      /\s$/u.test(nodeBefore.text ?? ""));
  tr.delete(position, leavesDoubleSpace ? end + 1 : end);
}

export function insertUploadingImagePills(
  tr: Transaction,
  images: readonly { name: string; label: string }[],
): Transaction {
  if (images.length === 0) return tr;
  const { schema } = tr.doc.type;
  const position = Selection.near(tr.doc.resolve(tr.selection.to), -1).to;
  const { nodeAfter } = tr.doc.resolve(position);
  const hasSpaceAfter = /^\s/u.test(nodeAfter?.text ?? "");
  const nodes = images.flatMap(({ name, label }, index) => [
    ...(index > 0 ? [schema.text(" ")] : []),
    schema.nodes.mention!.create(
      pillAttrs({
        kind: "attachment",
        path: `${UPLOADING_PATH_PREFIX}${name}`,
        label,
      }),
    ),
  ]);
  if (!hasSpaceAfter && nodeAfter?.type.name !== "hardBreak")
    nodes.push(schema.text(" "));
  const content = Fragment.fromArray(nodes);
  tr.insert(position, content);
  return tr.setSelection(
    TextSelection.create(
      tr.doc,
      position + content.size + (hasSpaceAfter ? 1 : 0),
    ),
  );
}

export function deleteAttachmentPills(
  tr: Transaction,
  { name, path }: ComposerAttachment,
): Transaction {
  const uploadingPath = `${UPLOADING_PATH_PREFIX}${name}`;
  for (const { position, mention } of attachmentPills(tr.doc).reverse()) {
    if (mention.path === path || mention.path === uploadingPath)
      deletePill(tr, position);
  }
  return tr;
}

export function syncAttachmentPills(
  state: EditorState,
  {
    attachments,
    uploadingImageNames,
    findUploaded,
  }: {
    attachments: readonly ComposerAttachment[];
    uploadingImageNames: ReadonlySet<string>;
    findUploaded: (name: string) => ComposerAttachment | undefined;
  },
): Transaction | null {
  const labels = imageLabelsByPath(attachments);
  const tr = state.tr;
  for (const { position, mention } of attachmentPills(state.doc).reverse()) {
    let path = mention.path;
    if (path.startsWith(UPLOADING_PATH_PREFIX)) {
      const name = path.slice(UPLOADING_PATH_PREFIX.length);
      if (uploadingImageNames.has(name)) continue;
      const uploaded = findUploaded(name);
      if (!uploaded) {
        deletePill(tr, position);
        continue;
      }
      path = uploaded.path;
    }
    const label =
      uploadingImageNames.size === 0 && IMAGE_LABEL.test(mention.label)
        ? (labels.get(path) ?? mention.label)
        : mention.label;
    if (path === mention.path && label === mention.label) continue;
    const attrs = pillAttrs({ kind: "attachment", path, label });
    tr.setNodeAttribute(position, "mention", attrs.mention);
    tr.setNodeAttribute(position, "serializedText", attrs.serializedText);
  }
  return tr.docChanged ? tr.setMeta("addToHistory", false) : null;
}
