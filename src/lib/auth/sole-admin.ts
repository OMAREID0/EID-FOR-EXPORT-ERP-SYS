/**
 * The plant has one admin. The login name is a username; Better Auth still
 * stores an email, so the username maps to a private address that is never
 * shown on the sign-in form.
 */
export const SOLE_ADMIN_USERNAME = "0m-ar";
export const SOLE_ADMIN_EMAIL = "0m-ar@plant.local";

const CLOSED = "This plant has one admin. New accounts are closed.";

/** Username or the internal address → the address Better Auth signs in. */
export function loginToEmail(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (value === SOLE_ADMIN_USERNAME || value === SOLE_ADMIN_EMAIL) return SOLE_ADMIN_EMAIL;
  return null;
}

export type ClosedAuth = { status: number; message: string };

/**
 * Block every way to create or switch an account. Sign-in is allowed only
 * when the body names the sole admin (username or internal email).
 */
export function closedAuthDecision(
  pathname: string,
  body: { email?: unknown; username?: unknown } | null,
): ClosedAuth | null {
  const path = pathname.toLowerCase();
  if (
    path.includes("sign-up") ||
    path.includes("signup") ||
    path.includes("oauth") ||
    path.includes("/callback") ||
    path.includes("sign-in/social") ||
    path.includes("reset-password") ||
    path.includes("request-password") ||
    path.includes("change-password") ||
    path.includes("change-email") ||
    path.includes("delete-user") ||
    path.includes("magic-link")
  ) {
    return { status: 403, message: CLOSED };
  }
  if (path.includes("sign-in")) {
    const raw = String(body?.email ?? body?.username ?? "");
    if (!loginToEmail(raw)) return { status: 403, message: "Only the plant admin can sign in." };
  }
  return null;
}
