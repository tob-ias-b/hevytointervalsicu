import * as oauth from "oauth4webapi";

const authorizationServer = {
  issuer: "https://intervals.icu",
  authorization_endpoint: "https://intervals.icu/oauth/authorize",
  token_endpoint: "https://intervals.icu/api/oauth/token"
};
const TOKEN_STORAGE_KEY = "hevy-to-intervals.oauth-token";
const PENDING_AUTH_STORAGE_KEY = "hevy-to-intervals.oauth-pending";
const STATE_MAX_AGE_MS = 10 * 60 * 1000;

export function createIntervalsAuth(clientId, redirectUri) {
  const client = { client_id: clientId };
  let accessToken = "";
  let athleteName = "";

  function saveConnection(token, name) {
    try {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify({
        accessToken: token,
        athleteName: name
      }));
    } catch (error) {
      throw new Error("The browser could not store the connection for this tab.");
    }
    accessToken = token;
    athleteName = name;
  }

  function clearConnection() {
    accessToken = "";
    athleteName = "";
    try {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch (error) {
      throw new Error("The browser could not remove the stored connection.");
    }
  }

  function restoreConnection() {
    try {
      const stored = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
      if (!stored) return;
      const connection = JSON.parse(stored);
      if (!connection || typeof connection.accessToken !== "string" || !connection.accessToken) {
        window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
        return;
      }
      accessToken = connection.accessToken;
      athleteName = typeof connection.athleteName === "string" ? connection.athleteName : "";
    } catch (error) {
      accessToken = "";
      athleteName = "";
      throw new Error("Browser session storage is unavailable.");
    }
  }

  async function connect() {
    if (!clientId) {
      throw new Error("Intervals.icu OAuth client ID is not configured for this app.");
    }

    const state = oauth.generateRandomState();
    const codeVerifier = oauth.generateRandomCodeVerifier();
    const codeChallenge = await oauth.calculatePKCECodeChallenge(codeVerifier);
    window.sessionStorage.setItem(PENDING_AUTH_STORAGE_KEY, JSON.stringify({
      state,
      codeVerifier,
      startedAt: Date.now()
    }));

    const authorizationUrl = new URL(authorizationServer.authorization_endpoint);
    authorizationUrl.searchParams.set("client_id", client.client_id);
    authorizationUrl.searchParams.set("redirect_uri", redirectUri);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("scope", "ACTIVITY:WRITE");
    authorizationUrl.searchParams.set("state", state);
    authorizationUrl.searchParams.set("code_challenge", codeChallenge);
    authorizationUrl.searchParams.set("code_challenge_method", "S256");
    window.location.assign(authorizationUrl);
  }

  async function completeCallback() {
    const callbackUrl = new URL(window.location.href);
    if (!callbackUrl.searchParams.has("code") && !callbackUrl.searchParams.has("error")) return null;

    window.history.replaceState(null, "", `${callbackUrl.pathname}${callbackUrl.hash}`);
    let pending;
    try {
      pending = JSON.parse(window.sessionStorage.getItem(PENDING_AUTH_STORAGE_KEY) || "null");
      window.sessionStorage.removeItem(PENDING_AUTH_STORAGE_KEY);
    } catch (error) {
      throw new Error("The browser could not retrieve the pending Intervals.icu authorization.");
    }

    if (
      !pending ||
      typeof pending.state !== "string" ||
      typeof pending.codeVerifier !== "string" ||
      typeof pending.startedAt !== "number" ||
      Date.now() - pending.startedAt > STATE_MAX_AGE_MS ||
      callbackUrl.searchParams.get("state") !== pending.state
    ) {
      throw new Error("The Intervals.icu authorization state did not match. Please connect again.");
    }

    const authorizationResponse = oauth.validateAuthResponse(
      authorizationServer,
      client,
      callbackUrl,
      pending.state
    );
    if (callbackUrl.searchParams.has("error")) {
      throw new Error("Intervals.icu authorization was cancelled or denied.");
    }

    const response = await oauth.authorizationCodeGrantRequest(
      authorizationServer,
      client,
      oauth.None(),
      authorizationResponse,
      redirectUri,
      pending.codeVerifier
    );
    const token = await oauth.processAuthorizationCodeResponse(
      authorizationServer,
      client,
      response
    );
    const grantedScopes = typeof token.scope === "string"
      ? token.scope.split(",").map((scope) => scope.trim())
      : [];
    if (
      typeof token.access_token !== "string" ||
      !token.access_token ||
      !grantedScopes.includes("ACTIVITY:WRITE")
    ) {
      throw new Error("Intervals.icu did not grant the required activity-write permission.");
    }

    const name = token.athlete && typeof token.athlete.name === "string"
      ? token.athlete.name
      : "";
    saveConnection(token.access_token, name);
    return { athleteName: name };
  }

  return Object.freeze({
    get accessToken() {
      return accessToken;
    },
    get athleteName() {
      return athleteName;
    },
    get isConnected() {
      return Boolean(accessToken);
    },
    clearConnection,
    completeCallback,
    connect,
    restoreConnection
  });
}
