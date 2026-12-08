// js/auth-utils.js — requireAdmin guard (extracted to avoid circular deps)
import { isCurrentUserAdmin } from "./auth.js";
import { confirmModal } from "./ui-utils.js";

export async function requireAdmin(action) {
  if (await isCurrentUserAdmin()) return true;
  await confirmModal(`${action} requires admin privileges. Please ask an admin to perform this action.`);
  return false;
}
