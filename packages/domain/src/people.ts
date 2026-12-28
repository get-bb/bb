import { z } from "zod";

/** Weakest first. Each role can do everything the one before it can. */
export const accessRoles = ["viewer", "editor", "admin"] as const;
export const accessRoleSchema = z.enum(accessRoles);
export type AccessRole = z.infer<typeof accessRoleSchema>;

export const accessLevelSchema = z.enum(["server", "project", "thread"]);
export type AccessLevel = z.infer<typeof accessLevelSchema>;

export const identityProviderSchema = z.enum(["bb"]);
export type IdentityProvider = z.infer<typeof identityProviderSchema>;

export const pluginAudienceSchema = z.enum(["owner", "everyone"]);
export type PluginAudience = z.infer<typeof pluginAudienceSchema>;

export const accessLogActionSchema = z.enum([
  "person-joined",
  "person-removed",
  "invite-created",
  "invite-revoked",
  "role-given",
  "role-removed",
  "made-private",
  "made-shared",
  "machine-shared",
  "machine-unshared",
  "plugin-audience",
  "question-answered",
]);
export type AccessLogAction = z.infer<typeof accessLogActionSchema>;

const roleRank: Readonly<Record<AccessRole, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
};

/** Whether `role` is enough where `need` is asked for. No role is never enough. */
export function roleAllows(role: AccessRole | null, need: AccessRole): boolean {
  return role !== null && roleRank[role] >= roleRank[need];
}

/** The weaker of two roles. No role at all is weaker than any. */
export function weakerRole(
  left: AccessRole | null,
  right: AccessRole | null,
): AccessRole | null {
  if (left === null || right === null) return null;
  return roleRank[left] <= roleRank[right] ? left : right;
}

export function strongerRole(
  left: AccessRole | null,
  right: AccessRole | null,
): AccessRole | null {
  if (left === null) return right;
  if (right === null) return left;
  return roleRank[left] >= roleRank[right] ? left : right;
}
