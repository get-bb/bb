import { Selector } from "@astryxdesign/core/Selector";

import {
  CODE_BLOCK_LANGUAGES,
  type CodeBlockLanguage,
  codeLanguageEntry,
  codeLanguageLabel,
} from "~/composer-code-languages";
import { syntheticFileNameForLanguageId } from "~/pierre-icons";

import { PierreEntryIcon } from "./PierreEntryIcon";

function LanguageIcon(props: { language: string; theme: "light" | "dark" }) {
  const fileName = props.language
    ? syntheticFileNameForLanguageId(props.language)
    : "file.txt";
  return (
    <PierreEntryIcon
      pathValue={fileName}
      kind="file"
      theme={props.theme}
      className="size-3.5"
    />
  );
}

// The plain-text entry has an empty id, which a selector cannot hold as a value.
const PLAIN = "\u0000plain";

/** A code block's language: Astryx's searchable selector, in the block's header. */
export function ComposerCodeBlockLanguagePicker(props: {
  language: string;
  theme: "light" | "dark";
  disabled: boolean;
  onChange: (language: string) => void;
}) {
  const current = codeLanguageEntry(props.language)?.id ?? props.language;
  const items: CodeBlockLanguage[] = CODE_BLOCK_LANGUAGES.some(
    (entry) => entry.id === current,
  )
    ? [...CODE_BLOCK_LANGUAGES]
    : [{ id: current, label: current }, ...CODE_BLOCK_LANGUAGES];

  return (
    <span className="-ml-1.5 flex min-w-0">
      <Selector
        presentation="adaptive"
        label={`Code language: ${codeLanguageLabel(props.language)}`}
        isLabelHidden
        variant="ghost"
        size="sm"
        hasSearch
        searchPlaceholder="Search languages"
        emptySearchText="No matching languages."
        isDisabled={props.disabled}
        value={current || PLAIN}
        options={items.map((entry) => ({
          value: entry.id || PLAIN,
          label: entry.label,
          icon: <LanguageIcon language={entry.id} theme={props.theme} />,
        }))}
        onChange={(value) => {
          const id = value === PLAIN ? "" : value;
          if (id !== current) props.onChange(id);
        }}
      />
    </span>
  );
}
