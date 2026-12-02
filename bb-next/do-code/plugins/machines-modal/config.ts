/** What the Modal connector is made with, from the deployment's environment. */
export type ModalConfig = {
  readonly tokenId: string | undefined;
  readonly tokenSecret: string | undefined;
  /** The Modal app the sandboxes belong to. */
  readonly app: string | undefined;
  /** The registry image they start from. */
  readonly image: string | undefined;
  readonly environment: string | undefined;
};

export function readModalConfig(env: Record<string, string | undefined>): ModalConfig {
  const optional = (name: string) => (env[name] === "" ? undefined : env[name]);
  return {
    tokenId: optional("MODAL_TOKEN_ID"),
    tokenSecret: optional("MODAL_TOKEN_SECRET"),
    app: optional("DOCODE_MODAL_APP"),
    image: optional("DOCODE_MODAL_IMAGE"),
    environment: optional("MODAL_ENVIRONMENT"),
  };
}
