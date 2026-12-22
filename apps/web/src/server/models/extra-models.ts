import type { Catalog, ChatMetadata } from "@bb/model-catalog";

export interface ModelEdits {
  extraModels: (Pick<ChatMetadata, "id" | "name"> &
    Partial<ChatMetadata> & { provider: string; extends: string })[];
  overrides: {
    provider: string;
    id: string;
    changes: Partial<Omit<ChatMetadata, "id">>;
  }[];
  disabledModels: Catalog["disabled"];
}

export const edits: ModelEdits = {
  extraModels: [],
  overrides: [],
  disabledModels: [],
};
