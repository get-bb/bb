const text = {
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
export const schema = { input: text, output: text };
