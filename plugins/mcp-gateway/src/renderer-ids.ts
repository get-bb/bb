import { z } from "zod";

export const elicitationCard = {
  id: "elicitation",
  input: z.json(),
  output: z.json(),
};
export const signInCard = {
  id: "sign-in",
  input: z.json(),
  output: z.json(),
};
export const approvalCard = {
  id: "approval",
  input: z.json(),
  output: z.json(),
};
export const secretCard = {
  id: "secret",
  input: z.json(),
  output: z.json(),
};
