// Who may use the app: anyone holding one of its Helix roles (helix.config.ts `roles`, assigned on
// the project's Access Control tab). Every invoice route exports this as `access`, so the platform
// refuses (403) someone who can open the app but holds no role, before the handler runs. What
// each role may do is FIN-API's decision (withHelixRoles in lib/validation.js).
// `helix dev`'s built-in user holds every declared role.

/** Role ids declared in helix.config.ts. Keep in step with `roles` there. */
export const APP_ROLES = ["ap_user", "manager", "rules_editor", "admin"] as const;

export const APP_USERS = { allowRoles: [...APP_ROLES] };

/** Where people are given a role, shown wherever roles used to be edited. */
export const ROLES_MANAGED_IN_HELIX =
  "Roles are given on this app's Access Control tab in Helix: AP user, Manager, Rules editor or Admin. Someone with no role can't use the app. A change applies on their next request, with no redeploy.";
