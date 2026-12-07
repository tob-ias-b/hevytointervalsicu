import { createIntervalsAuth } from "./intervals-auth.js";

"use strict";

const common = window.HevyIntervalsCommon;
const intervalsOAuthClientId = document.querySelector('meta[name="intervals-oauth-client-id"]').content.trim();
const intervalsRedirectUri = new URL("/apifeed/", window.location.origin).toString();
const intervalsAuth = createIntervalsAuth(intervalsOAuthClientId, intervalsRedirectUri);
const timezoneInput = document.querySelector("#timezone");
const hevyApiKeyInput = document.querySelector("#hevyApiKey");
const intervalsConnectionStatus = document.querySelector("#intervalsConnectionStatus");
const connectIntervalsButton = document.querySelector("#connectIntervalsButton");
const disconnectIntervalsButton = document.querySelector("#disconnectIntervalsButton");
const actionSelect = document.querySelector("#actionSelect");
const fetchButton = document.querySelector("#fetchButton");
const downloadButton = document.querySelector("#downloadButton");
const uploadButton = document.querySelector("#uploadButton");
const firstPageButton = document.querySelector("#firstPageButton");
const previousPageButton = document.querySelector("#previousPageButton");
const nextPageButton = document.querySelector("#nextPageButton");
const lastPageButton = document.querySelector("#lastPageButton");
const selectAllCheckbox = document.querySelector("#selectAllCheckbox");
const workoutList = document.querySelector("#workoutList");
const resultCount = document.querySelector("#resultCount");
const pageStatus = document.querySelector("#pageStatus");
const warnings = document.querySelector("#warnings");
const statusBadge = document.querySelector("#statusBadge");
const jsonDialog = document.querySelector("#jsonDialog");
const jsonPreview = document.querySelector("#jsonPreview");
const dialogTitle = document.querySelector("#dialogTitle");
const uploadErrorDialog = document.querySelector("#uploadErrorDialog");
const uploadErrorMessage = document.querySelector("#uploadErrorMessage");
const uploadErrorTitle = document.querySelector("#uploadErrorTitle");
const showUploadErrorJsonButton = document.querySelector("#showUploadErrorJsonButton");

const PAGE_SIZE = 10;
const REQUEST_TIMEOUT_MS = 15000;
let currentWorkouts = [];
let currentActivities = new Map();
let selectedWorkoutIds = new Set();
let currentPage = 0;
let pageCount = 0;
let isFetching = false;
let isUploading = false;
let isDisconnecting = false;
let uploadErrorResponseJson = null;
let uploadErrorHasJson = false;
let uploadErrorAction = "upload";

timezoneInput.value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function setStatus(message, type = "") {
  statusBadge.textContent = message;
  statusBadge.className = `status-badge ${type}`.trim();
}

function showWarning(message, type = "") {
  warnings.textContent = message;
  warnings.hidden = !message;
  warnings.className = `warnings ${type}`.trim();
}

function clearIntervalsConnection() {
  intervalsAuth.clearConnection();
  intervalsConnectionStatus.textContent = "Not connected.";
  updateControls();
}

function showActionError(action, message, responseJson = null, hasResponseJson = false) {
  uploadErrorAction = action;
  uploadErrorResponseJson = responseJson;
  uploadErrorHasJson = hasResponseJson;
  uploadErrorTitle.textContent = `${action === "delete" ? "Delete" : "Upload"} failed`;
  uploadErrorMessage.textContent = message;
  showUploadErrorJsonButton.hidden = !hasResponseJson;
  uploadErrorDialog.showModal();
}

function setDescription(set) {
  const weight = common.numberValue(set.weight_kg);
  const reps = common.numberValue(set.reps);
  const distance = common.numberValue(set.distance_meters);
  const duration = common.numberValue(set.duration_seconds);
  const details = [];

  if (weight > 0) details.push(`${common.formatNumber(weight)} kg`);
  if (reps > 0) details.push(`${common.formatNumber(reps)} reps`);
  if (distance > 0) details.push(`${common.formatNumber(distance)} m`);
  if (duration > 0) details.push(`${common.formatNumber(duration)} sec`);
  return details.join(" × ") || "Set";
}

function convertWorkout(workout) {
  const start = common.validDate(workout.start_time, "workout start time");
  const end = common.validDate(workout.end_time, "workout end time");
  const timeZone = timezoneInput.value.trim() || "UTC";
  const exercises = Array.isArray(workout.exercises) ? workout.exercises : [];
  const description = [];
  let setCount = 0;
  let kilogramsLifted = 0;

  if (workout.description?.trim()) description.push(workout.description.trim());
  for (const exercise of exercises) {
    const lines = [exercise.title || "Exercise"];
    if (exercise.notes?.trim()) lines.push(exercise.notes.trim());
    const sets = Array.isArray(exercise.sets) ? exercise.sets : [];
    setCount += sets.length;
    for (const set of sets) {
      const weight = common.numberValue(set.weight_kg);
      const reps = common.numberValue(set.reps);
      kilogramsLifted += weight * reps;
      lines.push(setDescription(set));
    }
    description.push(lines.join("\n"));
  }

  const elapsedSeconds = Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
  return {
    activity: {
      external_id: workout.id,
      name: workout.title || "Hevy workout",
      description: description.join("\n\n"),
      start_date_local: common.formatLocalIso(start, timeZone),
      start_date: start.toISOString().replace(".000Z", "Z"),
      timezone: timeZone,
      elapsed_time: elapsedSeconds,
      moving_time: elapsedSeconds,
      distance: 0,
      type: "WeightTraining",
      kg_lifted: kilogramsLifted,
      source: "MANUAL"
    },
    setCount
  };
}

async function fetchJson(url, options) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    if (!response.ok) {
      let detail = text;
      try {
        const data = JSON.parse(text);
        if (typeof data === "string") {
          detail = data;
        } else if (data && typeof data === "object") {
          const candidate = data.message || data.error || data.detail;
          detail = typeof candidate === "string" ? candidate : candidate ? JSON.stringify(candidate) : text;
        }
      } catch (error) {}
      throw new Error(`Request failed (${response.status}${response.statusText ? ` ${response.statusText}` : ""})${detail ? `: ${detail.slice(0, 400)}` : ""}`);
    }
    try {
      return text ? JSON.parse(text) : null;
    } catch (error) {
      throw new Error("The API returned an invalid JSON response.");
    }
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("The request timed out. Check your connection and try again.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function selectedActivities() {
  return currentWorkouts
    .filter((workout) => selectedWorkoutIds.has(workout.id))
    .map((workout) => currentActivities.get(workout.id).activity);
}

function updateControls() {
  const hasWorkouts = currentWorkouts.length > 0;
  const selectedCount = selectedWorkoutIds.size;
  const firstPage = currentPage <= 1;
  const lastPage = currentPage <= 0 || currentPage >= pageCount;
  const busy = isFetching || isUploading || isDisconnecting;

  fetchButton.disabled = busy;
  actionSelect.disabled = busy;
  firstPageButton.disabled = busy || firstPage;
  previousPageButton.disabled = busy || firstPage;
  nextPageButton.disabled = busy || lastPage;
  lastPageButton.disabled = busy || lastPage;
  selectAllCheckbox.disabled = !hasWorkouts || busy;
  workoutList.querySelectorAll(".workout-selection input").forEach((checkbox) => {
    checkbox.disabled = busy;
  });
  selectAllCheckbox.checked = hasWorkouts && selectedCount === currentWorkouts.length;
  selectAllCheckbox.indeterminate = selectedCount > 0 && selectedCount < currentWorkouts.length;
  downloadButton.disabled = selectedCount === 0 || busy;
  uploadButton.disabled = selectedCount === 0 || busy || !intervalsAuth.isConnected;
  connectIntervalsButton.disabled = busy || !intervalsOAuthClientId;
  disconnectIntervalsButton.disabled = busy;
  connectIntervalsButton.hidden = intervalsAuth.isConnected;
  disconnectIntervalsButton.hidden = !intervalsAuth.isConnected;
  uploadButton.textContent = actionSelect.value === "delete"
    ? "Delete selected from intervals.icu"
    : "Upload selected to intervals.icu";
  resultCount.textContent = currentPage > 0
    ? `${currentWorkouts.length} workout${currentWorkouts.length === 1 ? "" : "s"} · ${selectedCount} selected`
    : "No workouts loaded";
  pageStatus.textContent = `Page ${currentPage} of ${pageCount}`;
}

function showEmpty(message) {
  workoutList.innerHTML = "";
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.textContent = message;
  workoutList.append(empty);
}

function renderWorkouts() {
  workoutList.innerHTML = "";
  if (currentWorkouts.length === 0) {
    showEmpty("No workouts on this page.");
    updateControls();
    return;
  }

  for (const workout of currentWorkouts) {
    const converted = currentActivities.get(workout.id);
    const activity = converted.activity;
    const row = document.createElement("article");
    row.className = "workout-row";

    const selection = document.createElement("label");
    selection.className = "workout-selection";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedWorkoutIds.has(workout.id);
    checkbox.setAttribute("aria-label", `Select ${workout.title || "Hevy workout"}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedWorkoutIds.add(workout.id);
      else selectedWorkoutIds.delete(workout.id);
      updateControls();
    });
    selection.append(checkbox);

    const name = document.createElement("div");
    const title = document.createElement("div");
    title.className = "workout-name";
    title.textContent = workout.title || "Hevy workout";
    const meta = document.createElement("div");
    meta.className = "workout-meta";
    meta.textContent = workout.exercises?.length
      ? `${workout.exercises.length} exercise${workout.exercises.length === 1 ? "" : "s"}`
      : "No exercises";
    name.append(title, meta);

    const date = document.createElement("div");
    date.className = "date workout-meta";
    date.textContent = activity.start_date_local.replace("T", " ");

    const sets = document.createElement("div");
    sets.className = "sets workout-meta";
    sets.textContent = `${converted.setCount} set${converted.setCount === 1 ? "" : "s"}`;

    const lifted = document.createElement("div");
    lifted.className = "workout-number";
    lifted.textContent = `${common.formatNumber(activity.kg_lifted)} kg`;

    const view = document.createElement("button");
    view.type = "button";
    view.textContent = "View JSON";
    view.addEventListener("click", () => {
      dialogTitle.textContent = activity.name;
      jsonPreview.textContent = JSON.stringify(activity, null, 2);
      jsonDialog.showModal();
    });

    row.append(selection, name, date, sets, lifted, view);
    workoutList.append(row);
  }
  updateControls();
}

async function loadPage(requestedPage) {
  const key = hevyApiKeyInput.value.trim();
  if (!key) {
    setStatus("Hevy key required", "error");
    showWarning("Enter your Hevy API key to fetch workouts.");
    return;
  }

  isFetching = true;
  updateControls();
  setStatus("Fetching");
  showWarning("");

  try {
    const query = new URLSearchParams({ page: String(requestedPage), pageSize: String(PAGE_SIZE) });
    const data = await fetchJson(`https://api.hevyapp.com/v1/workouts?${query}`, {
      headers: { "api-key": key }
    });
    if (!data || !Array.isArray(data.workouts) || !Number.isInteger(data.page) || !Number.isInteger(data.page_count)) {
      throw new Error("Hevy returned an unexpected paginated workouts response.");
    }

    const activities = data.workouts.map((workout) => {
      if (!workout || typeof workout.id !== "string" || !workout.id) {
        throw new Error("Hevy returned a workout without an ID.");
      }
      return [workout.id, convertWorkout(workout)];
    });

    currentWorkouts = data.workouts;
    currentActivities = new Map(activities);
    selectedWorkoutIds = new Set();
    currentPage = data.page;
    pageCount = data.page_count;
    renderWorkouts();
    setStatus("Loaded", "success");
  } catch (error) {
    setStatus("Fetch failed", "error");
    showWarning(error.message || "Unable to fetch workouts from Hevy.");
  } finally {
    isFetching = false;
    updateControls();
  }
}

function downloadSelectedActivities() {
  const activities = selectedActivities();
  common.downloadJson(activities);
}

async function deleteSelectedActivities(selectedWorkouts) {
  const count = selectedWorkouts.length;
  if (!window.confirm(`Permanently delete ${count} selected workout${count === 1 ? "" : "s"} from Intervals.icu? This cannot be undone.`)) {
    return;
  }

  isUploading = true;
  updateControls();
  setStatus("Finding activities");
  showWarning("");
  const selectedIds = new Set(selectedWorkouts.map((workout) => workout.id));
  const activities = selectedWorkouts.map((workout) => currentActivities.get(workout.id).activity);
  const deleted = [];
  try {
    const lookup = await common.findMatchingIntervalsActivitiesWithToken(activities, intervalsAuth.accessToken);
    if (lookup.error) {
      if (lookup.error.status === 401) {
        clearIntervalsConnection();
        showWarning("Intervals.icu authorization has expired or was revoked. Connect again to continue.", "error");
      }
      setStatus("Delete failed", "error");
      showActionError("delete", lookup.error.message, lookup.error.responseJson, lookup.error.hasResponseJson);
      return;
    }

    const matches = lookup.matches;
    if (matches.length === 0) {
      selectedWorkoutIds = new Set([...selectedWorkoutIds].filter((id) => !selectedIds.has(id)));
      renderWorkouts();
      setStatus("Delete complete", "success");
      showWarning("Delete complete. Deleted 0 workouts from Intervals.icu.", "success");
      return;
    }

    const failures = [];
    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      setStatus(`Deleting ${index + 1}/${matches.length}`);
      try {
        const result = await common.intervalsOAuthRequest(
          `https://intervals.icu/api/v1/activity/${encodeURIComponent(match.intervalsId)}`,
          intervalsAuth.accessToken,
          { method: "DELETE" }
        );
        if (!result.response.ok) {
          if (result.response.status === 401) {
            clearIntervalsConnection();
            failures.push({
              message: "Intervals.icu authorization has expired or was revoked. Connect again to continue.",
              responseJson: result.responseJson,
              hasResponseJson: result.hasResponseJson
            });
            break;
          }
          failures.push(common.responseError(result.response, result.text, result.responseJson, result.hasResponseJson));
        } else {
          deleted.push(match);
        }
      } catch (error) {
        failures.push({
          message: common.actionRequestErrorMessage(error),
          responseJson: null,
          hasResponseJson: false
        });
      }
    }

    selectedWorkoutIds = new Set([...selectedWorkoutIds].filter((id) => !selectedIds.has(id)));
    renderWorkouts();

    if (failures.length > 0) {
      const message = `Deleted ${deleted.length} matching workout${deleted.length === 1 ? "" : "s"}. ${failures.length} deletion${failures.length === 1 ? "" : "s"} failed. ${failures[0].message}`;
      setStatus("Delete failed", "error");
      showActionError("delete", message, failures[0].responseJson, failures[0].hasResponseJson);
      return;
    }

    setStatus("Deleted", "success");
    showWarning(`Deleted ${deleted.length} workout${deleted.length === 1 ? "" : "s"} from Intervals.icu.`, "success");
  } catch (error) {
    setStatus("Delete failed", "error");
    showActionError("delete", common.actionRequestErrorMessage(error));
  } finally {
    isUploading = false;
    updateControls();
  }
}

async function uploadSelectedActivities() {
  const action = actionSelect.value;
  if (!intervalsAuth.isConnected) {
    setStatus("Connect Intervals.icu", "error");
    showWarning("Connect your Intervals.icu account before uploading or deleting workouts.");
    return;
  }

  const selected = currentWorkouts.filter((workout) => selectedWorkoutIds.has(workout.id));
  if (selected.length === 0) return;
  if (action === "delete") {
    await deleteSelectedActivities(selected);
    return;
  }

  const activities = selectedActivities();
  const uploadedCount = activities.length;

  isUploading = true;
  updateControls();
  setStatus("Uploading");
  showWarning("");
  try {
    const result = await common.intervalsOAuthRequest(
      "https://intervals.icu/api/v1/athlete/0/activities/manual/bulk",
      intervalsAuth.accessToken,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(activities)
      }
    );
    if (!result.response.ok) {
      if (result.response.status === 401) {
        clearIntervalsConnection();
        showWarning("Intervals.icu authorization has expired or was revoked. Connect again to continue.", "error");
      }
      const error = common.responseError(result.response, result.text, result.responseJson, result.hasResponseJson);
      setStatus("Upload failed", "error");
      showActionError("upload", error.message, error.responseJson, error.hasResponseJson);
      return;
    }

    setStatus("Uploaded", "success");
    showWarning(`Successfully uploaded ${uploadedCount} workout${uploadedCount === 1 ? "" : "s"} to Intervals.icu.`, "success");
  } catch (error) {
    setStatus("Upload failed", "error");
    showActionError("upload", common.actionRequestErrorMessage(error));
  } finally {
    isUploading = false;
    updateControls();
  }
}

async function connectIntervals() {
  try {
    await intervalsAuth.connect();
  } catch (error) {
    showWarning(error.message || "Could not start the Intervals.icu connection.", "error");
  }
}

async function completeIntervalsOAuthCallback() {
  try {
    const connection = await intervalsAuth.completeCallback();
    if (!connection) return;
    intervalsConnectionStatus.textContent = `Connected${connection.athleteName ? ` as ${connection.athleteName}` : ""}.`;
    showWarning("Intervals.icu connected successfully.", "success");
  } catch (error) {
    showWarning(error.message || "Could not complete the Intervals.icu connection.", "error");
  } finally {
    updateControls();
  }
}

async function disconnectIntervals() {
  isDisconnecting = true;
  updateControls();
  setStatus("Disconnecting");
  showWarning("");
  try {
    const result = await common.intervalsOAuthRequest(
      "https://intervals.icu/api/v1/disconnect-app",
      intervalsAuth.accessToken,
      { method: "DELETE" }
    );
    if (result.response.status === 401) {
      clearIntervalsConnection();
      setStatus("Disconnected", "success");
      showWarning("The Intervals.icu connection was already revoked.", "success");
      return;
    }
    if (!result.response.ok) {
      throw new Error(common.responseError(
        result.response,
        result.text,
        result.responseJson,
        result.hasResponseJson
      ).message);
    }
    clearIntervalsConnection();
    setStatus("Disconnected", "success");
    showWarning("Your Intervals.icu connection has been removed from this browser.", "success");
  } catch (error) {
    setStatus("Disconnect failed", "error");
    showWarning(common.actionRequestErrorMessage(error), "error");
  } finally {
    isDisconnecting = false;
    updateControls();
  }
}

fetchButton.addEventListener("click", () => loadPage(1));
firstPageButton.addEventListener("click", () => loadPage(1));
previousPageButton.addEventListener("click", () => loadPage(Math.max(1, currentPage - 1)));
nextPageButton.addEventListener("click", () => loadPage(Math.min(pageCount, currentPage + 1)));
lastPageButton.addEventListener("click", () => loadPage(pageCount));
selectAllCheckbox.addEventListener("change", () => {
  selectedWorkoutIds = selectAllCheckbox.checked
    ? new Set(currentWorkouts.map((workout) => workout.id))
    : new Set();
  renderWorkouts();
});
downloadButton.addEventListener("click", downloadSelectedActivities);
uploadButton.addEventListener("click", uploadSelectedActivities);
connectIntervalsButton.addEventListener("click", () => {
  void connectIntervals();
});
disconnectIntervalsButton.addEventListener("click", disconnectIntervals);
actionSelect.addEventListener("change", updateControls);
document.querySelector("#closeDialog").addEventListener("click", () => jsonDialog.close());
document.querySelector("#closeUploadErrorDialog").addEventListener("click", () => uploadErrorDialog.close());
showUploadErrorJsonButton.addEventListener("click", () => {
  if (!uploadErrorHasJson) return;
  uploadErrorDialog.close();
  dialogTitle.textContent = `${uploadErrorAction === "delete" ? "Delete" : "Upload"} error response`;
  jsonPreview.textContent = JSON.stringify(uploadErrorResponseJson, null, 2);
  jsonDialog.showModal();
});

showEmpty("Enter your Hevy API key, connect Intervals.icu, and select Fetch to load workouts.");
try {
  intervalsAuth.restoreConnection();
} catch (error) {
  intervalsConnectionStatus.textContent = error.message || "Browser session storage is unavailable.";
}
if (intervalsAuth.isConnected) {
  intervalsConnectionStatus.textContent = `Connected${intervalsAuth.athleteName ? ` as ${intervalsAuth.athleteName}` : ""}.`;
} else if (!intervalsOAuthClientId) {
  intervalsConnectionStatus.textContent = "Intervals.icu connection is not configured.";
}
updateControls();
void completeIntervalsOAuthCallback();
