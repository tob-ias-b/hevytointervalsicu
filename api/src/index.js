import { TableClient } from "@azure/data-tables";
import { app } from "@azure/functions";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual
} from "node:crypto";

const TABLE_NAME = "IntervalsOAuthSessions";
const PARTITION_KEY = "api-feed";
const SESSION_COOKIE = "__Host-intervals_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const OAUTH_STATE_MAX_AGE_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;
const INTERVALS_API = "https://intervals.icu";

let tableClientPromise;

function jsonResponse(status, body, headers = {}) {
  return {
    status,
    jsonBody: body,
    headers: {
      "Cache-Control": "no-store",
      ...headers
    }
  };
}

function appOrigin() {
  const configuredOrigin = process.env.APP_ORIGIN;
  if (!configuredOrigin) throw new Error("APP_ORIGIN is not configured.");
  const parsed = new URL(configuredOrigin);
  if (parsed.origin !== configuredOrigin || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error("APP_ORIGIN must be an origin with no path, query, or fragment.");
  }
  return configuredOrigin;
}

function callbackUrl() {
  const configuredUrl = process.env.INTERVALS_REDIRECT_URI;
  if (!configuredUrl) throw new Error("INTERVALS_REDIRECT_URI is not configured.");
  const parsed = new URL(configuredUrl);
  if (
    parsed.origin !== appOrigin() ||
    parsed.pathname !== "/api/intervals/callback" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("INTERVALS_REDIRECT_URI must be this app's /api/intervals/callback URL.");
  }
  return configuredUrl;
}

function returnUrl(result) {
  const parsed = new URL("/apifeed/", appOrigin());
  parsed.searchParams.set("intervals", result);
  return parsed.toString();
}

function cookieHeader(sessionId) {
  return `${SESSION_COOKIE}=${sessionId}; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}; Secure; HttpOnly; SameSite=Lax`;
}

function clearCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
}

function cookieSessionId(request) {
  const cookie = request.headers.get("cookie") || "";
  const value = cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

function encryptionKey() {
  const encoded = process.env.INTERVALS_TOKEN_ENCRYPTION_KEY;
  if (!encoded || !/^[A-Za-z0-9+\/]{43}=$/.test(encoded)) {
    throw new Error("INTERVALS_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("INTERVALS_TOKEN_ENCRYPTION_KEY must decode to 32 bytes.");
  return key;
}

function encryptSecret(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url")
  ].join(".");
}

function decryptSecret(value) {
  const parts = value.split(".");
  if (parts.length !== 3) throw new Error("Stored Intervals.icu credential is invalid.");
  const [encodedIv, encodedTag, encodedData] = parts;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(encodedIv, "base64url")
  );
  decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encodedData, "base64url")),
    decipher.final()
  ]).toString("utf8");
}

function stateHash(state) {
  return createHash("sha256").update(state).digest("hex");
}

function matchesState(expected, actual) {
  if (!expected || !actual || !/^[a-f0-9]{64}$/.test(expected)) return false;
  const actualHash = Buffer.from(stateHash(actual), "hex");
  const expectedHash = Buffer.from(expected, "hex");
  return timingSafeEqual(expectedHash, actualHash);
}

function createTableClient() {
  const connectionString = process.env.INTERVALS_STORAGE_CONNECTION_STRING;
  if (!connectionString) throw new Error("INTERVALS_STORAGE_CONNECTION_STRING is not configured.");
  const table = TableClient.fromConnectionString(connectionString, TABLE_NAME);
  return table.createTable()
    .catch((error) => {
      if (error.statusCode !== 409) throw error;
    })
    .then(() => table);
}

async function getTable() {
  if (!tableClientPromise) tableClientPromise = createTableClient();
  return tableClientPromise;
}

async function readSession(sessionId) {
  if (!sessionId) return null;
  const table = await getTable();
  try {
    const entity = await table.getEntity(PARTITION_KEY, sessionId);
    const expiresAt = Date.parse(entity.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    return entity;
  } catch (error) {
    if (error.statusCode === 404) return null;
    throw error;
  }
}

function sessionEntity(sessionId, fields = {}) {
  return {
    partitionKey: PARTITION_KEY,
    rowKey: sessionId,
    expiresAt: new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000).toISOString(),
    oauthStateHash: "",
    pkceVerifierCiphertext: "",
    pendingExpiresAt: "",
    tokenCiphertext: "",
    athleteId: "",
    athleteName: "",
    scopes: "",
    ...fields
  };
}

function storedSessionFields(session) {
  return {
    tokenCiphertext: session.tokenCiphertext || "",
    athleteId: session.athleteId || "",
    athleteName: session.athleteName || "",
    scopes: session.scopes || ""
  };
}

async function writeSession(sessionId, entity) {
  const table = await getTable();
  await table.upsertEntity(sessionEntity(sessionId, entity), "Replace");
}

async function activeSession(request) {
  return readSession(cookieSessionId(request));
}

async function requireIntervalsToken(request) {
  const session = await activeSession(request);
  if (!session?.tokenCiphertext) return null;
  return {
    session,
    accessToken: decryptSecret(session.tokenCiphertext)
  };
}

function requireSameOrigin(request) {
  try {
    const origin = request.headers.get("origin");
    return Boolean(origin && origin === appOrigin());
  } catch (error) {
    return false;
  }
}

function logError(context, description, error) {
  context.error(description, error instanceof Error ? error.message : "Unknown error");
}

async function refreshConnectionStatus(request, context) {
  try {
    const session = await activeSession(request);
    return jsonResponse(200, {
      connected: Boolean(session?.tokenCiphertext),
      athleteName: session?.tokenCiphertext ? session.athleteName : ""
    });
  } catch (error) {
    logError(context, "Could not read the Intervals.icu connection.", error);
    return jsonResponse(500, { error: "Could not check the Intervals.icu connection." });
  }
}

async function connectIntervals(request, context) {
  try {
    const clientId = process.env.INTERVALS_CLIENT_ID;
    if (!clientId || !process.env.INTERVALS_CLIENT_SECRET) {
      throw new Error("Intervals.icu OAuth client credentials are not configured.");
    }
    const redirectUri = callbackUrl();
    const sessionId = cookieSessionId(request) || randomBytes(32).toString("hex");
    const previous = await readSession(sessionId);
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");

    await writeSession(sessionId, {
      tokenCiphertext: previous?.tokenCiphertext || "",
      athleteId: previous?.athleteId || "",
      athleteName: previous?.athleteName || "",
      scopes: previous?.scopes || "",
      oauthStateHash: stateHash(state),
      pkceVerifierCiphertext: encryptSecret(verifier),
      pendingExpiresAt: new Date(Date.now() + OAUTH_STATE_MAX_AGE_MS).toISOString()
    });

    const authorizeUrl = new URL("/oauth/authorize", INTERVALS_API);
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("scope", "ACTIVITY:WRITE");
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("code_challenge", challenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");

    return {
      status: 302,
      headers: {
        Location: authorizeUrl.toString(),
        "Set-Cookie": cookieHeader(sessionId),
        "Cache-Control": "no-store"
      }
    };
  } catch (error) {
    logError(context, "Could not start Intervals.icu OAuth.", error);
    return jsonResponse(500, { error: "Could not start the Intervals.icu connection. Check the Function configuration." });
  }
}

async function oauthCallback(request, context) {
  let sessionId;
  let session;
  try {
    sessionId = cookieSessionId(request);
    session = await readSession(sessionId);
    const url = new URL(request.url);
    const state = url.searchParams.get("state");
    if (
      !session ||
      !matchesState(session.oauthStateHash, state) ||
      !session.pendingExpiresAt ||
      Date.parse(session.pendingExpiresAt) <= Date.now()
    ) {
      return { status: 302, headers: { Location: returnUrl("failed"), "Cache-Control": "no-store" } };
    }

    const providerError = url.searchParams.get("error");
    if (providerError) {
      await writeSession(sessionId, {
        ...storedSessionFields(session)
      });
      return { status: 302, headers: { Location: returnUrl("denied"), "Cache-Control": "no-store" } };
    }

    const code = url.searchParams.get("code");
    if (!code) {
      await writeSession(sessionId, storedSessionFields(session));
      return { status: 302, headers: { Location: returnUrl("failed"), "Cache-Control": "no-store" } };
    }

    const body = new URLSearchParams({
      client_id: process.env.INTERVALS_CLIENT_ID || "",
      client_secret: process.env.INTERVALS_CLIENT_SECRET || "",
      code,
      code_verifier: decryptSecret(session.pkceVerifierCiphertext)
    });
    const response = await fetch(`${INTERVALS_API}/api/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const responseText = await response.text();
    let tokenData;
    try {
      tokenData = responseText ? JSON.parse(responseText) : null;
    } catch (error) {
      logError(context, "Intervals.icu returned an invalid OAuth response.", error);
      return { status: 302, headers: { Location: returnUrl("failed"), "Cache-Control": "no-store" } };
    }

    if (
      !response.ok ||
      !tokenData ||
      typeof tokenData.access_token !== "string" ||
      !tokenData.access_token ||
      !tokenData.athlete ||
      !["string", "number"].includes(typeof tokenData.athlete.id) ||
      !String(tokenData.athlete.id) ||
      typeof tokenData.scope !== "string" ||
      !tokenData.scope.split(",").map((scope) => scope.trim()).includes("ACTIVITY:WRITE")
    ) {
      context.error("Intervals.icu OAuth token exchange failed.", response.status);
      return { status: 302, headers: { Location: returnUrl("failed"), "Cache-Control": "no-store" } };
    }

    await writeSession(sessionId, {
      tokenCiphertext: encryptSecret(tokenData.access_token),
      athleteId: String(tokenData.athlete.id),
      athleteName: typeof tokenData.athlete.name === "string" ? tokenData.athlete.name : "",
      scopes: typeof tokenData.scope === "string" ? tokenData.scope : ""
    });
    return { status: 302, headers: { Location: returnUrl("connected"), "Cache-Control": "no-store" } };
  } catch (error) {
    logError(context, "Intervals.icu OAuth callback failed.", error);
    return { status: 302, headers: { Location: returnUrl("failed"), "Cache-Control": "no-store" } };
  }
}

async function disconnectIntervals(request, context) {
  if (!requireSameOrigin(request)) return jsonResponse(403, { error: "Request origin was not accepted." });
  try {
    const sessionId = cookieSessionId(request);
    const session = await readSession(sessionId);
    if (!sessionId || !session) {
      return jsonResponse(200, { connected: false }, { "Set-Cookie": clearCookieHeader() });
    }

    if (session.tokenCiphertext) {
      const accessToken = decryptSecret(session.tokenCiphertext);
      const response = await fetch(`${INTERVALS_API}/api/v1/disconnect-app`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (!response.ok && response.status !== 401) {
        context.error("Intervals.icu token revocation failed.", response.status);
        return jsonResponse(502, { error: "Intervals.icu could not revoke the connection. Please try again." });
      }
    }

    const table = await getTable();
    await table.deleteEntity(PARTITION_KEY, sessionId);
    return jsonResponse(200, { connected: false }, { "Set-Cookie": clearCookieHeader() });
  } catch (error) {
    logError(context, "Could not disconnect Intervals.icu.", error);
    return jsonResponse(500, { error: "Could not disconnect Intervals.icu." });
  }
}

async function intervalsRequest(accessToken, url, method, body, context) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    logError(context, "Could not reach Intervals.icu.", error);
    return jsonResponse(502, { error: "Could not reach Intervals.icu. Check your connection and try again." });
  }

  const text = await response.text();
  let jsonBody;
  try {
    jsonBody = text ? JSON.parse(text) : null;
  } catch (error) {
    jsonBody = { message: text.slice(0, 400) };
  }
  if (response.status === 204) {
    return {
      status: 204,
      headers: { "Cache-Control": "no-store" }
    };
  }
  return jsonResponse(response.status, jsonBody);
}

async function activityList(request, context) {
  if (!requireSameOrigin(request)) return jsonResponse(403, { error: "Request origin was not accepted." });
  try {
    const credentials = await requireIntervalsToken(request);
    if (!credentials) return jsonResponse(401, { error: "Connect your Intervals.icu account first." });

    const incoming = new URL(request.url).searchParams;
    const oldest = incoming.get("oldest");
    const newest = incoming.get("newest");
    const limit = incoming.get("limit");
    const fields = incoming.get("fields");
    const dateTimePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
    if (
      !oldest ||
      !newest ||
      !dateTimePattern.test(oldest) ||
      !dateTimePattern.test(newest) ||
      limit !== "10000" ||
      fields !== "id,external_id"
    ) {
      return jsonResponse(400, { error: "Activity lookup parameters were invalid." });
    }
    const query = new URLSearchParams({ oldest, newest, limit, fields });
    const result = await intervalsRequest(
      credentials.accessToken,
      `${INTERVALS_API}/api/v1/athlete/0/activities?${query}`,
      "GET",
      null,
      context
    );
    if (result.status === 401) {
      await writeSession(cookieSessionId(request), {
        ...storedSessionFields(credentials.session),
        tokenCiphertext: ""
      });
    }
    return result;
  } catch (error) {
    logError(context, "Could not look up Intervals.icu activities.", error);
    return jsonResponse(500, { error: "Could not look up Intervals.icu activities." });
  }
}

async function uploadActivities(request, context) {
  if (!requireSameOrigin(request)) return jsonResponse(403, { error: "Request origin was not accepted." });
  try {
    const credentials = await requireIntervalsToken(request);
    if (!credentials) return jsonResponse(401, { error: "Connect your Intervals.icu account first." });

    let activities;
    try {
      activities = await request.json();
    } catch (error) {
      return jsonResponse(400, { error: "Request body must be valid JSON." });
    }
    if (!Array.isArray(activities) || activities.length === 0 || activities.length > 100) {
      return jsonResponse(400, { error: "Provide between 1 and 100 activities." });
    }
    if (activities.some((activity) => !activity || typeof activity !== "object" || Array.isArray(activity))) {
      return jsonResponse(400, { error: "Each activity must be a JSON object." });
    }
    const result = await intervalsRequest(
      credentials.accessToken,
      `${INTERVALS_API}/api/v1/athlete/0/activities/manual/bulk`,
      "POST",
      activities,
      context
    );
    if (result.status === 401) {
      await writeSession(cookieSessionId(request), {
        ...storedSessionFields(credentials.session),
        tokenCiphertext: ""
      });
    }
    return result;
  } catch (error) {
    logError(context, "Could not upload Intervals.icu activities.", error);
    return jsonResponse(500, { error: "Could not upload activities to Intervals.icu." });
  }
}

async function deleteActivity(request, context) {
  if (!requireSameOrigin(request)) return jsonResponse(403, { error: "Request origin was not accepted." });
  try {
    const credentials = await requireIntervalsToken(request);
    if (!credentials) return jsonResponse(401, { error: "Connect your Intervals.icu account first." });
    const id = request.params.id;
    if (
      typeof id !== "string" ||
      !id ||
      id.length > 128 ||
      id === "." ||
      id === ".." ||
      /[\u0000-\u0020\u007f\/\\?#]/.test(id)
    ) {
      return jsonResponse(400, { error: "Activity ID was invalid." });
    }
    const result = await intervalsRequest(
      credentials.accessToken,
      `${INTERVALS_API}/api/v1/activity/${encodeURIComponent(id)}`,
      "DELETE",
      null,
      context
    );
    if (result.status === 401) {
      await writeSession(cookieSessionId(request), {
        ...storedSessionFields(credentials.session),
        tokenCiphertext: ""
      });
    }
    return result;
  } catch (error) {
    logError(context, "Could not delete the Intervals.icu activity.", error);
    return jsonResponse(500, { error: "Could not delete the Intervals.icu activity." });
  }
}

app.http("intervalsConnectionStatus", {
  route: "intervals/connection",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: refreshConnectionStatus
});

app.http("intervalsConnect", {
  route: "intervals/connect",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: connectIntervals
});

app.http("intervalsCallback", {
  route: "intervals/callback",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: oauthCallback
});

app.http("intervalsDisconnect", {
  route: "intervals/connection",
  methods: ["DELETE"],
  authLevel: "anonymous",
  handler: disconnectIntervals
});

app.http("intervalsActivityList", {
  route: "intervals/activities",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: activityList
});

app.http("intervalsActivitiesBulkUpload", {
  route: "intervals/activities/manual/bulk",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: uploadActivities
});

app.http("intervalsActivityDelete", {
  route: "intervals/activities/{id}",
  methods: ["DELETE"],
  authLevel: "anonymous",
  handler: deleteActivity
});
