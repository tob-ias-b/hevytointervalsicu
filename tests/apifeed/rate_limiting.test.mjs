import assert from "node:assert/strict";
import test from "node:test";

globalThis.window = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout
};

await import("../../wwwroot/common.js");
const common = globalThis.window.HevyIntervalsCommon;

test("Intervals.icu requests use a rolling 10-request-per-second limit", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalSetTimeout = globalThis.window.setTimeout;
  const originalClearTimeout = globalThis.window.clearTimeout;
  let now = 1000;
  let fetchCount = 0;

  try {
    Date.now = () => now;
    globalThis.fetch = async () => {
      fetchCount += 1;
      return new Response("{}", { status: 200 });
    };
    globalThis.window.setTimeout = (callback, milliseconds) => {
      if (milliseconds !== 15000) {
        now += milliseconds;
        callback();
      }
      return milliseconds;
    };
    globalThis.window.clearTimeout = () => {};

    for (let index = 0; index < 11; index += 1) {
      await common.intervalsOAuthRequest(
        "https://intervals.icu/api/v1/athlete/0/activities",
        "token"
      );
    }

    assert.equal(fetchCount, 11);
    assert.equal(now, 2000);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    globalThis.window.setTimeout = originalSetTimeout;
    globalThis.window.clearTimeout = originalClearTimeout;
  }
});

test("Intervals.icu requests honor Retry-After on 429 responses", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalSetTimeout = globalThis.window.setTimeout;
  const originalClearTimeout = globalThis.window.clearTimeout;
  let now = 3000;
  let fetchCount = 0;

  try {
    Date.now = () => now;
    globalThis.fetch = async () => {
      fetchCount += 1;
      if (fetchCount === 1) {
        return new Response("limited", {
          status: 429,
          headers: { "Retry-After": "1" }
        });
      }
      return new Response("{}", { status: 200 });
    };
    globalThis.window.setTimeout = (callback, milliseconds) => {
      if (milliseconds !== 15000) {
        now += milliseconds;
        callback();
      }
      return milliseconds;
    };
    globalThis.window.clearTimeout = () => {};

    const result = await common.intervalsOAuthRequest(
      "https://intervals.icu/api/v1/athlete/0/activities",
      "token"
    );

    assert.equal(result.response.status, 200);
    assert.equal(fetchCount, 2);
    assert.equal(now, 4000);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    globalThis.window.setTimeout = originalSetTimeout;
    globalThis.window.clearTimeout = originalClearTimeout;
  }
});
