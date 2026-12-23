import * as config from "./config.js";
import * as offline from "./offline.js";
import * as localapi from "./localapi.js";

const JSON_HEADERS = { "Content-Type": "application/json" };

/* A phone on the wrong Wi-Fi leaves a request hanging for a long time. Give up
 * after a while so the screen can say what is wrong instead of staying blank. */
const TIMEOUT_MS = 15000;

/* Session and account administration can never be replayed later: a stale login
 * or a role change is meaningless, so those requests fail instead of queueing. */
const NOT_QUEUEABLE = [/^\/auth\//, /^\/users/];

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function messageFrom(data) {
  if (!data) return "Request failed";
  if (typeof data.detail === "string") return data.detail;
  if (Array.isArray(data.detail)) {
    return data.detail
      .map((d) => `${(d.loc || []).slice(1).join(".")}: ${d.msg}`)
      .join("; ");
  }
  return "Request failed";
}

function handleUnauthorized(status, path) {
  if (status === 401 && !path.startsWith("/auth/login")) {
    window.dispatchEvent(new CustomEvent("fitter:signed-out"));
  }
}

/* ---------- installed app: answer from the phone's own database ---------- */

async function localCall(method, path, opts = {}) {
  try {
    return await localapi.request(method, path, opts);
  } catch (err) {
    if (err && err.name === "LocalError") {
      handleUnauthorized(err.status, path);
      throw new ApiError(err.message, err.status);
    }
    throw err;
  }
}

/* ---------- browser: talk to the server, with offline queue ---------- */

function request(path, { method, body, ifVersion, opId } = {}) {
  const headers = {};
  if (body !== undefined) Object.assign(headers, JSON_HEADERS);
  if (opId) headers["X-Client-Op-Id"] = opId;
  if (ifVersion !== undefined && ifVersion !== null) {
    headers["X-Record-Version"] = String(ifVersion);
  }
  const session = config.token();
  if (session) headers["Authorization"] = `Bearer ${session}`;
  // The installed app asks for a token instead of a cookie, and labels itself so
  // the server can answer accordingly.
  if (config.isApp()) headers["X-Fitter-Client"] = "app";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return fetch(config.apiUrl(path), {
    method,
    credentials: "same-origin",
    headers: Object.keys(headers).length ? headers : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: controller.signal,
  }).finally(() => clearTimeout(timer));
}

async function parse(res, path) {
  if (res.status === 204) return null;
  const type = res.headers.get("content-type") || "";
  const text = await res.text().catch(() => "");
  let data = null;
  let parsed = false;
  if (type.includes("json") && text) {
    try {
      data = JSON.parse(text);
      parsed = true;
    } catch {
      parsed = false;
    }
  }
  if (!res.ok) {
    handleUnauthorized(res.status, path);
    throw new ApiError(messageFrom(parsed ? data : null), res.status);
  }
  // A web page here means the address points at something that is not the API
  // (the app's own files, or another server). Never treat it as real data.
  if (parsed || res.status === 204) return data;
  const kind = type ? `, ${type.split(";")[0]}` : "";
  throw new ApiError(
    `The server did not answer with data (HTTP ${res.status}${kind} from ${config.apiUrl(path)}). Check the server address.`,
    0
  );
}

async function read(path) {
  if (config.isApp()) return localCall("GET", path);
  let res;
  try {
    res = await request(path, { method: "GET" });
  } catch {
    // No network: fall back to the last answer this device saw for this screen.
    const cached = await offline.cacheGet(path);
    if (cached) {
      window.dispatchEvent(
        new CustomEvent("fitter:offline-read", { detail: { path, savedAt: cached.savedAt } })
      );
      return cached.data;
    }
    throw new ApiError("You are offline and this screen has not been saved on this device yet.", 0);
  }
  const data = await parse(res, path);
  offline.cachePut(path, data);
  return data;
}

async function write(path, { method, body, ifVersion }) {
  if (config.isApp()) {
    const data = await localCall(method, path, { body, ifVersion });
    if (data && typeof data.token === "string") config.setToken(data.token);
    if (path === "/auth/logout") config.clearToken();
    return data;
  }
  let res;
  try {
    res = await request(path, { method, body, ifVersion });
  } catch {
    // Only an unreachable server is queued; rejections below are real answers.
    if (NOT_QUEUEABLE.some((pattern) => pattern.test(path))) {
      throw new ApiError("You are offline. Reconnect and try again.", 0);
    }
    const op = await offline.enqueue({ method, path, body, ifVersion });
    if (!op) throw new ApiError("You are offline and this change could not be saved on this device.", 0);
    window.dispatchEvent(new CustomEvent("fitter:queued", { detail: { op } }));
    return { queued: true, op };
  }
  const data = await parse(res, path);
  if (data && typeof data.token === "string") config.setToken(data.token);
  if (path === "/auth/logout") config.clearToken();
  return data;
}

export async function api(path, { method = "GET", body, ifVersion } = {}) {
  return method === "GET" ? read(path) : write(path, { method, body, ifVersion });
}

export const get = (path) => read(path);
export const post = (path, body) => write(path, { method: "POST", body });
export const put = (path, body, opts = {}) => write(path, { method: "PUT", body, ...opts });
export const patch = (path, body, opts = {}) => write(path, { method: "PATCH", body, ...opts });
export const del = (path, opts = {}) => write(path, { method: "DELETE", ...opts });

/** Upload a file (custom exercise image). Works offline in the app. */
export async function upload(path, formData) {
  if (config.isApp()) return localCall("POST", path, { formData });
  const headers = {};
  const session = config.token();
  if (session) headers["Authorization"] = `Bearer ${session}`;
  if (config.isApp()) headers["X-Fitter-Client"] = "app";
  const res = await fetch(config.apiUrl(path), {
    method: "POST",
    body: formData,
    credentials: "same-origin",
    headers,
  });
  return parse(res, path);
}
