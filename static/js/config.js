/* Where the app finds the server.
 *
 * In a browser the server also sends the UI, so every path is relative: the API
 * is on the same origin as the page.
 *
 * The installed Android/iOS app carries its own copy of the UI (it must, or it
 * would not open without a connection). Its origin is localhost, so it needs to
 * be told once where the server is. That address is saved on the device, and
 * the session is a bearer token instead of a cookie, because a cookie cannot
 * cross from the app's origin to the server's.
 */

/* Shown on the sign-in screen and in errors so a stale install is easy to spot. */
export const APP_BUILD = "2026-12-23 18:00";

import { mediaUrl as localMediaUrl } from "./localdb.js";

const SERVER_KEY = "fitter.server";
const TOKEN_KEY = "fitter.token";
const SYNC_TOKEN_KEY = "fitter.syncToken";

/** True inside the installed app, false in a normal browser tab. */
export function isApp() {
  const capacitor = globalThis.Capacitor;
  if (capacitor && typeof capacitor.isNativePlatform === "function") {
    return capacitor.isNativePlatform();
  }
  // Fallback: the app bundle is served from localhost with no port.
  return location.hostname === "localhost" && location.port === "";
}

/** "192.168.1.50:8000" -> "http://192.168.1.50:8000" */
function normalize(url) {
  const value = String(url || "").trim().replace(/\/+$/, "");
  if (!value) return "";
  return /^https?:\/\//i.test(value) ? value : `http://${value}`;
}

export function serverUrl() {
  if (!isApp()) return "";
  return normalize(localStorage.getItem(SERVER_KEY) || "");
}

export function saveServer(url) {
  const value = normalize(url);
  try {
    if (value) localStorage.setItem(SERVER_KEY, value);
    else localStorage.removeItem(SERVER_KEY);
  } catch {
    /* private mode: the address just will not persist */
  }
  return value;
}

/** "http://192.168.1.50" -> "http://192.168.1.50:8000"; "" when a port is set. */
export function withPort(url, port) {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.port) return "";
    parsed.port = String(port);
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return "";
  }
}

export function apiUrl(path) {
  return `${serverUrl()}/api${path}`;
}

/** Uploaded files live in the phone's local copy in the app; bundled ones stay local. */
export function assetUrl(path) {
  if (!path || !isApp()) return path;
  if (path.startsWith("/media/")) {
    const local = localMediaUrl(path);
    if (local) return local;
    return `${serverUrl()}${path}`;
  }
  return path;
}

export function token() {
  if (!isApp()) return "";
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(value) {
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function clearToken() {
  setToken("");
}

/** Sync code (SYNC_TOKEN of the server). Kept on the device only. */
export function syncToken() {
  if (!isApp()) return "";
  try {
    return (localStorage.getItem(SYNC_TOKEN_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function saveSyncToken(value) {
  const clean = String(value || "").trim();
  try {
    if (clean) localStorage.setItem(SYNC_TOKEN_KEY, clean);
    else localStorage.removeItem(SYNC_TOKEN_KEY);
  } catch {
    /* ignore */
  }
  return clean;
}
