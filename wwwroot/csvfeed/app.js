"use strict";

import { createIntervalsAuth } from "../apifeed/intervals-auth.js";

const common = window.HevyIntervalsCommon;
const csvFile = document.querySelector("#csvFile");
const timezoneInput = document.querySelector("#timezone");
const intervalsOAuthClientId = document.querySelector('meta[name="intervals-oauth-client-id"]').content.trim();
const intervalsRedirectUri = new URL("/csvfeed/", window.location.origin).toString();
const intervalsAuth = createIntervalsAuth(intervalsOAuthClientId, intervalsRedirectUri);
const intervalsConnectionStatus = document.querySelector("#intervalsConnectionStatus");
const connectIntervalsButton = document.querySelector("#connectIntervalsButton");
const disconnectIntervalsButton = document.querySelector("#disconnectIntervalsButton");
const actionSelect = document.querySelector("#actionSelect");
const convertButton = document.querySelector("#convertButton");
const downloadButton = document.querySelector("#downloadButton");
const uploadButton = document.querySelector("#uploadButton");
const selectAllCheckbox = document.querySelector("#selectAllCheckbox");
const workoutList = document.querySelector("#workoutList");
const resultCount = document.querySelector("#resultCount");
const warnings = document.querySelector("#warnings");
const statusBadge = document.querySelector("#statusBadge");
const jsonDialog = document.querySelector("#jsonDialog");
const jsonPreview = document.querySelector("#jsonPreview");
const dialogTitle = document.querySelector("#dialogTitle");
const uploadErrorDialog = document.querySelector("#uploadErrorDialog");
const uploadErrorMessage = document.querySelector("#uploadErrorMessage");
const uploadErrorTitle = document.querySelector("#uploadErrorTitle");
const showUploadErrorJsonButton = document.querySelector("#showUploadErrorJsonButton");

let activities = [];
let selectedActivityIds = new Set();
let uploadErrorResponseJson = null;
let uploadErrorHasJson = false;
let uploadErrorAction = "upload";
let isUploading = false;
let isDisconnecting = false;

timezoneInput.value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function setStatus(message, type = "") {
  statusBadge.textContent = message;
  statusBadge.className = `status-badge ${type}`.trim();
}

function showUploadMessage(message, type) {
  warnings.textContent = message;
  warnings.className = `warnings ${type}`;
  warnings.hidden = false;
}

function clearIntervalsConnection() {
  intervalsAuth.clearConnection();
  intervalsConnectionStatus.textContent = "Not connected.";
  updateSelectionControls();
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

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      row.push(field);
      field = "";
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const headers = rows.shift().map((header) => header.trim());
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

function parseSourceDate(value) {
  const match = /^\s*(\d{1,2}) ([A-Za-z]{3}) (\d{4}), (\d{1,2}):(\d{2})\s*$/.exec(value);
  if (!match) throw new Error(`Unsupported date format: ${value}`);
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = monthNames.indexOf(match[2]);
  if (month < 0) throw new Error(`Unsupported month: ${match[2]}`);
  return {
    year: Number(match[3]),
    month,
    day: Number(match[1]),
    hour: Number(match[4]),
    minute: Number(match[5])
  };
}

function getTimeZoneOffsetMinutes(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);

  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  const representedAsUtc = Date.UTC(
    Number(values.year), Number(values.month) - 1, Number(values.day),
    Number(values.hour), Number(values.minute), Number(values.second)
  );
  return Math.round((representedAsUtc - date.getTime()) / 60000);
}

function localDateToUtcIso(local, timeZone) {
  const wallClockUtc = Date.UTC(local.year, local.month, local.day, local.hour, local.minute, 0);
  let utcGuess = wallClockUtc;

  for (let i = 0; i < 3; i += 1) {
    const offset = getTimeZoneOffsetMinutes(new Date(utcGuess), timeZone);
    const adjusted = wallClockUtc - offset * 60000;
    if (adjusted === utcGuess) break;
    utcGuess = adjusted;
  }

  return new Date(utcGuess).toISOString().replace(".000Z", "Z");
}

function compactSetLines(rows) {
  const exerciseMap = [];

  for (const row of rows) {
    let exercise = exerciseMap.find((item) => item.title === row.exercise_title);
    if (!exercise) {
      exercise = { title: row.exercise_title, sets: [] };
      exerciseMap.push(exercise);
    }

    const weight = common.numberValue(row.weight_kg);
    const reps = common.numberValue(row.reps);
    const key = `${weight}|${reps}`;
    const existing = exercise.sets.find((set) => set.key === key);
    if (existing) {
      existing.count += 1;
    } else {
      exercise.sets.push({ key, weight, reps, count: 1 });
    }
  }

  return exerciseMap.map((exercise) => {
    const setLines = exercise.sets.map((set) => {
      const weightText = set.weight > 0 ? `${common.formatNumber(set.weight)} kg × ` : "";
      const repsText = set.reps > 0 ? `${common.formatNumber(set.reps)} reps` : "bodyweight";
      const countText = set.count > 1 ? ` × ${set.count}` : "";
      return `${weightText}${repsText}${countText}`;
    });
    return `${exercise.title}\n${setLines.join("\n")}`;
  }).join("\n\n");
}

async function convertRows(rows) {
  const workouts = new Map();

  for (const row of rows) {
    const title = (row.title || "").trim();
    const startTime = (row.start_time || "").trim();
    const endTime = (row.end_time || "").trim();
    if (!title || !startTime || !endTime) continue;

    const key = `${title}|${startTime}|${endTime}`;
    if (!workouts.has(key)) workouts.set(key, { title, startTime, endTime, rows: [] });
    workouts.get(key).rows.push(row);
  }

  const timezone = timezoneInput.value.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format();
  } catch (error) {
    throw new Error(`Unknown timezone: ${timezone}`);
  }

  const output = [];
  for (const workout of workouts.values()) {
    const start = parseSourceDate(workout.startTime);
    const end = parseSourceDate(workout.endTime);
    const startUtc = localDateToUtcIso(start, timezone);
    const endUtc = localDateToUtcIso(end, timezone);
    const elapsedSeconds = Math.round((new Date(endUtc).getTime() - new Date(startUtc).getTime()) / 1000);

    const kgLifted = workout.rows.reduce((sum, row) => sum + common.numberValue(row.weight_kg) * common.numberValue(row.reps), 0);
    const hash = await common.sha256(`${workout.title}|${workout.startTime}|${workout.endTime}`);

    output.push({
      id: hash,
      external_id: hash,
      name: workout.title,
      description: compactSetLines(workout.rows),
      start_date_local: common.formatLocalIso(start),
      start_date: startUtc,
      timezone,
      elapsed_time: Math.max(0, elapsedSeconds),
      moving_time: Math.max(0, elapsedSeconds),
      distance: 0,
      type: "WeightTraining",
      kg_lifted: kgLifted,
      source: "MANUAL"
    });
  }

  return output.sort((a, b) => b.start_date.localeCompare(a.start_date));
}

function renderActivities(items) {
  workoutList.innerHTML = "";

  if (items.length === 0) {
    workoutList.innerHTML = '<div class="empty">No valid workouts found in this CSV.</div>';
    updateSelectionControls();
    return;
  }

  for (const activity of items) {
    const row = document.createElement("article");
    row.className = "workout-row";

    const selection = document.createElement("label");
    selection.className = "workout-selection";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedActivityIds.has(activity.id);
    checkbox.setAttribute("aria-label", `Select ${activity.name}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedActivityIds.add(activity.id);
      else selectedActivityIds.delete(activity.id);
      updateSelectionControls();
    });
    selection.append(checkbox);

    const name = document.createElement("div");
    name.innerHTML = `<div class="workout-name"></div><div class="workout-meta">${activity.description.split("\n\n").length} exercise${activity.description.includes("\n\n") ? "s" : ""}</div>`;
    name.querySelector(".workout-name").textContent = activity.name;

    const date = document.createElement("div");
    date.className = "date workout-meta";
    date.textContent = activity.start_date_local.replace("T", " ");

    const sets = document.createElement("div");
    sets.className = "sets workout-meta";
    const setCount = (activity.description.match(/kg ×|reps|bodyweight/g) || []).length;
    sets.textContent = `${setCount} set groups`;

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

  updateSelectionControls();
}

function updateSelectionControls() {
  const selectedCount = selectedActivityIds.size;
  selectAllCheckbox.disabled = activities.length === 0;
  selectAllCheckbox.checked = activities.length > 0 && selectedCount === activities.length;
  selectAllCheckbox.indeterminate = selectedCount > 0 && selectedCount < activities.length;
  uploadButton.disabled = selectedCount === 0 || !intervalsAuth.isConnected || isUploading || isDisconnecting;
  uploadButton.textContent = actionSelect.value === "delete"
    ? "Delete selected from intervals.icu"
    : "Upload selected to intervals.icu";
  resultCount.textContent = activities.length > 0
    ? `${activities.length} workout${activities.length === 1 ? "" : "s"} · ${selectedCount} selected`
    : "0 workouts";
  connectIntervalsButton.hidden = intervalsAuth.isConnected;
  connectIntervalsButton.disabled = isUploading || isDisconnecting;
  disconnectIntervalsButton.hidden = !intervalsAuth.isConnected;
  disconnectIntervalsButton.disabled = isUploading || isDisconnecting;
  actionSelect.disabled = isUploading || isDisconnecting;
}

convertButton.addEventListener("click", async () => {
  if (!csvFile.files.length) {
    setStatus("Choose CSV", "error");
    warnings.hidden = false;
    warnings.textContent = "Choose a Hevy workout_data.csv or compatible CSV export first.";
    return;
  }

  try {
    convertButton.disabled = true;
    setStatus("Converting");
    const text = await csvFile.files[0].text();
    const rows = parseCsv(text);
    const required = ["title", "start_time", "end_time", "exercise_title"];
    const missing = required.filter((header) => !(header in rows[0] || {}));
    if (missing.length) throw new Error(`Missing required CSV columns: ${missing.join(", ")}`);

    activities = await convertRows(rows);
    selectedActivityIds = new Set();
    renderActivities(activities);

    const invalidRows = rows.filter((row) => !row.title || !row.start_time || !row.end_time || !row.exercise_title).length;
    warnings.hidden = invalidRows === 0;
    warnings.textContent = invalidRows ? `${invalidRows} incomplete CSV row(s) were ignored.` : "";

    downloadButton.disabled = activities.length === 0;
    updateSelectionControls();
    setStatus("Converted", "success");
  } catch (error) {
    setStatus("Error", "error");
    warnings.hidden = false;
    warnings.textContent = error.message;
  } finally {
    convertButton.disabled = false;
  }
});

selectAllCheckbox.addEventListener("change", () => {
  selectedActivityIds = selectAllCheckbox.checked
    ? new Set(activities.map((activity) => activity.id))
    : new Set();
  renderActivities(activities);
});

downloadButton.addEventListener("click", () => {
  common.downloadJson(activities);
});

async function deleteSelectedActivities(selectedActivities) {
  const count = selectedActivities.length;
  if (!window.confirm(`Permanently delete ${count} selected workout${count === 1 ? "" : "s"} from Intervals.icu? This cannot be undone.`)) {
    return;
  }

  isUploading = true;
  updateSelectionControls();
  setStatus("Finding activities");
  showUploadMessage("", "");
  const deleted = [];
  try {
    const lookup = await common.findMatchingIntervalsActivitiesWithToken(
      selectedActivities,
      intervalsAuth.accessToken
    );
    if (lookup.error) {
      if (lookup.error.status === 401) {
        clearIntervalsConnection();
        showUploadMessage("Intervals.icu authorization has expired or was revoked. Connect again to continue.", "error");
      }
      setStatus("Delete failed", "error");
      showActionError("delete", lookup.error.message, lookup.error.responseJson, lookup.error.hasResponseJson);
      return;
    }

    const matches = lookup.matches;
    if (matches.length === 0) {
      for (const activity of selectedActivities) selectedActivityIds.delete(activity.id);
      updateSelectionControls();
      setStatus("Delete complete", "success");
      showUploadMessage("Delete complete. Deleted 0 workouts from Intervals.icu.", "success");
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
            showUploadMessage("Intervals.icu authorization has expired or was revoked. Connect again to continue.", "error");
          }
          failures.push(common.responseError(result.response, result.text, result.responseJson, result.hasResponseJson));
          if (result.response.status === 401) break;
        } else {
          deleted.push(match.sourceActivity);
        }
      } catch (error) {
        failures.push({
          message: common.actionRequestErrorMessage(error),
          responseJson: null,
          hasResponseJson: false
        });
      }
    }

    for (const activity of selectedActivities) selectedActivityIds.delete(activity.id);
    updateSelectionControls();

    if (failures.length > 0) {
      const message = `Deleted ${deleted.length} matching workout${deleted.length === 1 ? "" : "s"}. ${failures.length} deletion${failures.length === 1 ? "" : "s"} failed. ${failures[0].message}`;
      setStatus("Delete failed", "error");
      showActionError("delete", message, failures[0].responseJson, failures[0].hasResponseJson);
      return;
    }

    setStatus("Deleted", "success");
    showUploadMessage(`Deleted ${deleted.length} workout${deleted.length === 1 ? "" : "s"} from Intervals.icu.`, "success");
  } catch (error) {
    setStatus("Delete failed", "error");
    showActionError("delete", common.actionRequestErrorMessage(error));
  } finally {
    isUploading = false;
    updateSelectionControls();
  }
}

uploadButton.addEventListener("click", async () => {
  const action = actionSelect.value;
  if (!intervalsAuth.isConnected) {
    setStatus("Connect Intervals.icu", "error");
    showUploadMessage("Connect your Intervals.icu account before uploading or deleting workouts.", "error");
    return;
  }

  const selectedActivities = activities.filter((activity) => selectedActivityIds.has(activity.id));
  if (selectedActivities.length === 0) return;
  if (action === "delete") {
    await deleteSelectedActivities(selectedActivities);
    return;
  }
  const uploadedCount = selectedActivities.length;

  isUploading = true;
  updateSelectionControls();
  setStatus("Uploading");
  showUploadMessage("", "");
  try {
    const result = await common.intervalsOAuthRequest(
      "https://intervals.icu/api/v1/athlete/0/activities/manual/bulk",
      intervalsAuth.accessToken,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selectedActivities)
      }
    );

    if (!result.response.ok) {
      if (result.response.status === 401) {
        clearIntervalsConnection();
        showUploadMessage("Intervals.icu authorization has expired or was revoked. Connect again to continue.", "error");
      }
      const error = common.responseError(result.response, result.text, result.responseJson, result.hasResponseJson);
      setStatus("Upload failed", "error");
      showActionError("upload", error.message, error.responseJson, error.hasResponseJson);
      return;
    }

    setStatus("Uploaded", "success");
    showUploadMessage(`Successfully uploaded ${uploadedCount} workout${uploadedCount === 1 ? "" : "s"} to Intervals.icu.`, "success");
  } catch (error) {
    setStatus("Upload failed", "error");
    showActionError("upload", common.actionRequestErrorMessage(error));
  } finally {
    isUploading = false;
    updateSelectionControls();
  }
});

async function connectIntervals() {
  try {
    await intervalsAuth.connect();
  } catch (error) {
    showUploadMessage(error.message || "Could not start the Intervals.icu connection.", "error");
  }
}

async function completeIntervalsOAuthCallback() {
  try {
    const connection = await intervalsAuth.completeCallback();
    if (!connection) return;
    intervalsConnectionStatus.textContent = `Connected${connection.athleteName ? ` as ${connection.athleteName}` : ""}.`;
    showUploadMessage("Intervals.icu connected successfully.", "success");
  } catch (error) {
    showUploadMessage(error.message || "Could not complete the Intervals.icu connection.", "error");
  } finally {
    updateSelectionControls();
  }
}

async function disconnectIntervals() {
  isDisconnecting = true;
  updateSelectionControls();
  setStatus("Disconnecting");
  showUploadMessage("", "");
  try {
    const result = await common.intervalsOAuthRequest(
      "https://intervals.icu/api/v1/disconnect-app",
      intervalsAuth.accessToken,
      { method: "DELETE" }
    );
    if (result.response.status === 401) {
      clearIntervalsConnection();
      setStatus("Disconnected", "success");
      showUploadMessage("The Intervals.icu connection was already revoked.", "success");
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
    showUploadMessage("Your Intervals.icu connection has been removed from this browser.", "success");
  } catch (error) {
    setStatus("Disconnect failed", "error");
    showUploadMessage(common.actionRequestErrorMessage(error), "error");
  } finally {
    isDisconnecting = false;
    updateSelectionControls();
  }
}

connectIntervalsButton.addEventListener("click", () => {
  void connectIntervals();
});
disconnectIntervalsButton.addEventListener("click", disconnectIntervals);
actionSelect.addEventListener("change", updateSelectionControls);

document.querySelector("#closeDialog").addEventListener("click", () => jsonDialog.close());
document.querySelector("#closeUploadErrorDialog").addEventListener("click", () => uploadErrorDialog.close());
showUploadErrorJsonButton.addEventListener("click", () => {
  if (!uploadErrorHasJson) return;
  uploadErrorDialog.close();
  dialogTitle.textContent = `${uploadErrorAction === "delete" ? "Delete" : "Upload"} error response`;
  jsonPreview.textContent = JSON.stringify(uploadErrorResponseJson, null, 2);
  jsonDialog.showModal();
});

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
updateSelectionControls();
void completeIntervalsOAuthCallback();
