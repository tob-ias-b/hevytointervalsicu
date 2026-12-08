import assert from "node:assert/strict";
import test from "node:test";
import * as oauth from "oauth4webapi";
import { createIntervalsAuth } from "../../wwwroot/apifeed/intervals-auth.js";

test("public-client authorization-code exchange uses PKCE without a client secret", async () => {
  const authorizationServer = {
    issuer: "https://intervals.icu",
    authorization_endpoint: "https://intervals.icu/oauth/authorize",
    token_endpoint: "https://intervals.icu/api/oauth/token"
  };
  const client = { client_id: "test-public-client" };
  const redirectUri = "https://example.test/apifeed/";
  const callbackUrl = new URL(`${redirectUri}?code=test-code&state=test-state`);
  const params = oauth.validateAuthResponse(
    authorizationServer,
    client,
    callbackUrl,
    "test-state"
  );
  assert.throws(() => oauth.validateAuthResponse(
    authorizationServer,
    client,
    callbackUrl,
    "wrong-state"
  ));

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), authorizationServer.token_endpoint);
    const body = new URLSearchParams(options.body);
    assert.equal(body.get("client_id"), client.client_id);
    assert.equal(body.get("code_verifier"), "test-code-verifier");
    assert.equal(body.has("client_secret"), false);
    return new Response(JSON.stringify({
      access_token: "test-access-token",
      token_type: "Bearer",
      scope: "ACTIVITY:WRITE",
      athlete: { id: "123", name: "Test athlete" }
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  try {
    const response = await oauth.authorizationCodeGrantRequest(
      authorizationServer,
      client,
      oauth.None(),
      params,
      redirectUri,
      "test-code-verifier"
    );
    const token = await oauth.processAuthorizationCodeResponse(
      authorizationServer,
      client,
      response
    );
    assert.equal(token.access_token, "test-access-token");
    assert.equal(token.scope, "ACTIVITY:WRITE");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Intervals auth helper completes PKCE and restores the tab-scoped connection", async () => {
  const redirectUri = "https://example.test/apifeed/";
  const storage = new Map();
  const previousWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  let authorizationUrl;
  let replacedUrl;

  globalThis.window = {
    sessionStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    },
    location: {
      href: redirectUri,
      assign: (url) => {
        authorizationUrl = new URL(url);
      }
    },
    history: {
      replaceState: (_state, _title, url) => {
        replacedUrl = url;
      }
    }
  };
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), "https://intervals.icu/api/oauth/token");
    const body = new URLSearchParams(options.body);
    assert.equal(body.get("client_id"), "test-public-client");
    assert.equal(body.has("client_secret"), false);
    return new Response(JSON.stringify({
      access_token: "test-access-token",
      token_type: "Bearer",
      scope: "ACTIVITY:WRITE",
      athlete: { name: "Test athlete" }
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  try {
    const auth = createIntervalsAuth("test-public-client", redirectUri);
    await auth.connect();
    assert.equal(authorizationUrl.searchParams.get("scope"), "ACTIVITY:WRITE");
    assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authorizationUrl.searchParams.get("redirect_uri"), redirectUri);

    const pending = JSON.parse(storage.get("hevy-to-intervals.oauth-pending"));
    window.location.href = `${redirectUri}?code=test-code&state=${pending.state}`;
    const connection = await auth.completeCallback();
    assert.deepEqual(connection, { athleteName: "Test athlete" });
    assert.equal(replacedUrl, "/apifeed/");
    assert.equal(auth.isConnected, true);
    assert.equal(auth.accessToken, "test-access-token");

    const restoredAuth = createIntervalsAuth("test-public-client", redirectUri);
    restoredAuth.restoreConnection();
    assert.equal(restoredAuth.isConnected, true);
    assert.equal(restoredAuth.athleteName, "Test athlete");
    restoredAuth.clearConnection();
    assert.equal(restoredAuth.isConnected, false);
    assert.equal(storage.has("hevy-to-intervals.oauth-token"), false);
  } finally {
    globalThis.window = previousWindow;
    globalThis.fetch = originalFetch;
  }
});
