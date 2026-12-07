import { error, type Cookies } from "@sveltejs/kit";

const STATE_COOKIE = "google_oauth_state";
const COOKIE_PATH = "/api/auth/google/callback";

export const googleAuthorizationUrl = (
  clientId: string,
  redirectUri: string,
  userId: string,
  cookies: Cookies
): string => {
  const state = crypto.randomUUID();
  cookies.set(STATE_COOKIE, JSON.stringify([userId, state]), {
    path: COOKIE_PATH,
    httpOnly: true,
    sameSite: "lax",
    maxAge: 600
  });

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.file",
    access_type: "offline",
    prompt: "consent",
    state
  }).toString();
  return url.href;
};

export const consumeGoogleOAuthState = (
  state: string | null,
  userId: string,
  cookies: Cookies
): void => {
  if (!state || cookies.get(STATE_COOKIE) !== JSON.stringify([userId, state])) {
    error(400, "Invalid authorization state");
  }
  cookies.delete(STATE_COOKIE, { path: COOKIE_PATH });
};
