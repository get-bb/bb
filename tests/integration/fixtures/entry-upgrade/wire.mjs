export const text = {
  "~standard": {
    version: 1,
    vendor: "fixture",
    validate(value) {
      return typeof value === "string"
        ? { value }
        : { issues: [{ message: "Expected a string" }] };
    },
  },
};
const call = { input: text, output: text };
export const reads = { current: call, save: call, lookup: call };
