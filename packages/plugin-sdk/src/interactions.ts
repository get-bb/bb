import type {
  PluginInteractionRequest,
  PluginInteractionResult,
  StandardSchemaV1,
  StandardSchemaV1InferInput as Input,
  StandardSchemaV1InferOutput as Output,
} from "@get-bb/plugin-sdk";
export interface Interaction {
  readonly id: string;
  readonly input: StandardSchemaV1;
  readonly output: StandardSchemaV1;
}
export function defineInteraction<const D extends Interaction>(
  contract: D,
): Readonly<D> {
  if (!/^[a-zA-Z0-9_-]+$/.test(contract.id) || typeof contract.id !== "string")
    throw new TypeError("Invalid interaction id");
  for (const schema of [contract.input, contract.output]) {
    if (
      schema?.["~standard"]?.version !== 1 ||
      typeof schema["~standard"].validate !== "function"
    )
      throw new TypeError("Expected Standard Schema v1");
  }
  return Object.freeze({ ...contract });
}
export type InteractionResult<D extends Interaction> =
  | Extract<PluginInteractionResult, { outcome: "cancelled" }>
  | {
      outcome: "submitted";
      value: Output<D["output"]>;
      /**
       * Who answered. When you send the answer on yourself, do it as them with
       * `ctx.people.actAs`, or it counts as the owner's.
       */
      personId?: string;
    };
export type InteractionOptions<D extends Interaction> = Omit<
  PluginInteractionRequest,
  "payload" | "rendererId" | "describeSubmission"
> & {
  signal?: AbortSignal;
  describeSubmission?(
    value: Output<D["output"]>,
  ): ReturnType<NonNullable<PluginInteractionRequest["describeSubmission"]>>;
};
export interface Interactions {
  request<D extends Interaction>(
    contract: D,
    input: NoInfer<Input<D["input"]>>,
    options: InteractionOptions<NoInfer<D>>,
  ): Promise<InteractionResult<D>>;
}
