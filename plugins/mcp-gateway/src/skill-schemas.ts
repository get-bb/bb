import { z } from "zod";

export const connectionSkillSchema = z.strictObject({
  uri: z.string(),
  name: z.string(),
  description: z.string(),
  files: z.number().nullable(),
});
export type ConnectionSkill = z.infer<typeof connectionSkillSchema>;

export const connectionSkillsSchema = z.strictObject({
  skills: z.array(connectionSkillSchema),
  error: z.string().nullable(),
});
export type ConnectionSkills = z.infer<typeof connectionSkillsSchema>;
