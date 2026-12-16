"use strict";

const HevyIntervalsCommon = (() => {
  const REQUEST_TIMEOUT_MS = 15000;
  const REQUESTS_PER_SECOND = 10;
  const MAX_429_RETRIES = 3;
  const DEFAULT_429_RETRY_MS = 1000;
  const requestTimestamps = [];
  let requestCapacityQueue = Promise.resolve();

  function delay(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  async function waitForIntervalsCapacity() {
    let release;
    const previous = requestCapacityQueue;
    requestCapacityQueue = new Promise((resolve) => {
      release = resolve;
    });
    await previous;

    try {
      while (true) {
        const now = Date.now();
        while (requestTimestamps.length > 0 && requestTimestamps[0] <= now - 1000) {
          requestTimestamps.shift();
        }
        if (requestTimestamps.length < REQUESTS_PER_SECOND) {
          requestTimestamps.push(now);
          return;
        }
        await delay(requestTimestamps[0] + 1000 - now);
      }
    } finally {
      release();
    }
  }

  function retryAfterMilliseconds(response) {
    const retryAfter = response.headers.get("Retry-After");
    if (!retryAfter) return DEFAULT_429_RETRY_MS;

    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.ceil(seconds * 1000);
    }

    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) {
      return Math.max(0, retryAt - Date.now());
    }
    return DEFAULT_429_RETRY_MS;
  }

  async function fetchIntervalsResponse(url, options) {
    let retries = 0;
    while (true) {
      await waitForIntervalsCapacity();
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        if (response.status !== 429 || retries >= MAX_429_RETRIES) {
          return response;
        }
        retries += 1;
        await delay(retryAfterMilliseconds(response));
      } catch (error) {
        if (error.name === "AbortError") {
          throw new Error("The request timed out. Check your connection and try again.");
        }
        throw error;
      } finally {
        window.clearTimeout(timeoutId);
      }
    }
  }

  function formatNumber(value) {
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
  }

  function numberValue(value) {
    if (value === "" || value == null) return 0;
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  async function sha256(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  }

  function responseError(response, text, responseJson, hasResponseJson) {
    let detail = text;
    if (typeof responseJson === "string") {
      detail = responseJson;
    } else if (responseJson && typeof responseJson === "object") {
      const candidate = responseJson.message || responseJson.error || responseJson.detail;
      detail = typeof candidate === "string"
        ? candidate
        : candidate
          ? JSON.stringify(candidate)
          : text;
    }
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
    const suffix = detail ? `: ${detail.slice(0, 400)}` : "";
    return {
      message: `Intervals.icu returned HTTP ${status}${suffix}`,
      status: response.status,
      responseJson,
      hasResponseJson
    };
  }

  async function intervalsRequest(url, key, options = {}) {
    const response = await fetchIntervalsResponse(url, {
      ...options,
      headers: {
        "Authorization": `Basic ${btoa(`API_KEY:${key}`)}`,
        ...options.headers
      }
    });
    const text = (await response.text()).trim();
    let responseJson = null;
    let hasResponseJson = false;
    if (text) {
      try {
        responseJson = JSON.parse(text);
        hasResponseJson = true;
      } catch (error) {}
    }
    return { response, text, responseJson, hasResponseJson };
  }

  async function intervalsOAuthRequest(url, accessToken, options = {}) {
    const target = new URL(url);
    if (
      target.origin !== "https://intervals.icu" ||
      !target.pathname.startsWith("/api/v1/") ||
      typeof accessToken !== "string" ||
      !accessToken
    ) {
      throw new Error("Invalid Intervals.icu OAuth request.");
    }
    const response = await fetchIntervalsResponse(target, {
      ...options,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...options.headers
      }
    });
    const text = (await response.text()).trim();
    let responseJson = null;
    let hasResponseJson = false;
    if (text) {
      try {
        responseJson = JSON.parse(text);
        hasResponseJson = true;
      } catch (error) {}
    }
    return { response, text, responseJson, hasResponseJson };
  }

  function actionRequestErrorMessage(error) {
    if (error.name === "AbortError") {
      return "The request timed out. Check your connection and try again.";
    }
    if (error instanceof TypeError || /failed to fetch|networkerror/i.test(error.message || "")) {
      return "Could not reach the API. Check your connection and whether the service is available.";
    }
    return error.message || "Unable to complete the Intervals.icu request.";
  }

  function dateAfter(dateString) {
    const date = new Date(`${dateString}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
  }

  function formatLocalIso(value, timeZone) {
    let values;
    if (value instanceof Date) {
      try {
        const parts = new Intl.DateTimeFormat("en-GB", {
          timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hourCycle: "h23"
        }).formatToParts(value);
        values = Object.fromEntries(parts
          .filter((part) => part.type !== "literal")
          .map((part) => [part.type, part.value]));
      } catch (error) {
        throw new Error(`Unknown timezone: ${timeZone}`);
      }
      return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}`;
    }

    const pad = (part) => String(part).padStart(2, "0");
    return `${value.year}-${pad(value.month + 1)}-${pad(value.day)}T${pad(value.hour)}:${pad(value.minute)}:00`;
  }

  function validDate(value, label) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) throw new Error(`Hevy returned an invalid ${label}.`);
    return date;
  }

  function downloadJson(items, filename = "intervals_icu_manual_activities.json") {
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function findMatchingIntervalsActivities(selectedActivities, key) {
    return findMatchingIntervalsActivitiesUsing(selectedActivities, (query) =>
      intervalsRequest(`https://intervals.icu/api/v1/athlete/0/activities?${query}`, key)
    );
  }

  async function findMatchingIntervalsActivitiesWithToken(selectedActivities, accessToken) {
    return findMatchingIntervalsActivitiesUsing(selectedActivities, (query) =>
      intervalsOAuthRequest(
        `https://intervals.icu/api/v1/athlete/0/activities?${query}`,
        accessToken
      )
    );
  }

  async function findMatchingIntervalsActivitiesUsing(selectedActivities, request) {
    const selectedByExternalId = new Map();
    const dates = [];
    for (const activity of selectedActivities) {
      const date = activity.start_date_local.slice(0, 10);
      if (!activity.external_id || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new Error(`Cannot safely identify the Intervals.icu activity for "${activity.name}".`);
      }
      if (selectedByExternalId.has(activity.external_id)) {
        throw new Error(`More than one selected workout has the same external ID. No workouts were deleted.`);
      }
      selectedByExternalId.set(activity.external_id, activity);
      dates.push(date);
    }

    dates.sort();
    const oldest = dates[0];
    const newest = dateAfter(dates[dates.length - 1]);
    const query = new URLSearchParams({
      oldest: `${oldest}T00:00:00`,
      newest: `${newest}T00:00:00`,
      limit: "10000",
      fields: "id,external_id"
    });
    const result = await request(query);
    if (!result.response.ok) {
      return { error: responseError(result.response, result.text, result.responseJson, result.hasResponseJson) };
    }
    if (!Array.isArray(result.responseJson)) {
      throw new Error("Intervals.icu returned an unexpected activity-list response while resolving selected workouts.");
    }
    if (result.responseJson.length >= 10000) {
      throw new Error(`Intervals.icu returned 10,000 or more activities from ${oldest} through ${dates[dates.length - 1]}; refusing to delete without an unambiguous lookup.`);
    }

    const matchesByExternalId = new Map();
    for (const candidate of result.responseJson) {
      if (!selectedByExternalId.has(candidate.external_id)) continue;
      if (!matchesByExternalId.has(candidate.external_id)) matchesByExternalId.set(candidate.external_id, []);
      matchesByExternalId.get(candidate.external_id).push(candidate);
    }

    const matches = [];
    for (const activity of selectedActivities) {
      const found = matchesByExternalId.get(activity.external_id) || [];
      if (found.length > 1) {
        throw new Error(`More than one Intervals.icu activity matches "${activity.name}". No workouts were deleted.`);
      }
      if (found.length === 1) {
        if (typeof found[0].id !== "string" || !found[0].id) {
          throw new Error(`The matching Intervals.icu activity for "${activity.name}" has no usable ID.`);
        }
        matches.push({ sourceActivity: activity, intervalsId: found[0].id });
      }
    }
    return { matches };
  }

  return Object.freeze({
    REQUEST_TIMEOUT_MS,
    formatNumber,
    numberValue,
    sha256,
    responseError,
    intervalsRequest,
    intervalsOAuthRequest,
    actionRequestErrorMessage,
    dateAfter,
    formatLocalIso,
    validDate,
    downloadJson,
    findMatchingIntervalsActivities,
    findMatchingIntervalsActivitiesWithToken
  });
})();

window.HevyIntervalsCommon = HevyIntervalsCommon;
