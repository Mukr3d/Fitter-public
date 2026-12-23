import * as api from "./api.js";
import * as config from "./config.js";
import * as offline from "./offline.js";
import * as appsync from "./appsync.js";
import { clear, h, openModal, toast } from "./ui.js";
import { renderDashboard } from "./views/dashboard.js";
import { renderNutrition } from "./views/nutrition.js";
import { renderFoods } from "./views/foods.js";
import { renderWorkouts } from "./views/workouts.js";
import { renderExercises } from "./views/exercises.js";
import { renderCalendar } from "./views/calendar.js";
import { renderProgress } from "./views/progress.js";
import { renderProfile } from "./views/profile.js";
import { renderSettings } from "./views/settings.js";

const ROUTES = {
  dashboard: { title: "Dashboard", icon: "🏠", label: "Home", view: renderDashboard },
  nutrition: { title: "Nutrition", icon: "🍽️", label: "Food", view: renderNutrition },
  foods: { title: "Food library", icon: "🥗", label: "Foods", view: renderFoods },
  workouts: { title: "Workouts", icon: "🏋️", label: "Train", view: renderWorkouts },
  exercises: { title: "Exercise library", icon: "💪", label: "Library", view: renderExercises },
  calendar: { title: "Calendar", icon: "📅", label: "Calendar", view: renderCalendar },
  progress: { title: "Progress", icon: "📈", label: "Progress", view: renderProgress },
  profile: { title: "Profile", icon: "👤", label: "Me", view: renderProfile },
  settings: { title: "Settings", icon: "⚙️", label: "Settings", view: renderSettings },
};

// The phone bar keeps 4 top pages; the "More" button opens every route in ROUTES,
// so no page can drop out of the phone menu.
const BOTTOM_NAV = ["dashboard", "nutrition", "workouts", "progress"];

const appRoot = document.getElementById("app");
let currentUser = null;
let viewEl = null;
let navEls = [];
let syncBar = null;
let renderSeq = 0;

const syncState = {
  pending: 0,
  conflicts: 0,
  failed: 0,
  offline: !navigator.onLine,
  stale: false,
};

const ctx = {
  get user() {
    return currentUser;
  },
  setUser(user) {
    currentUser = user;
    updateUserChrome();
  },
  navigate(path) {
    window.location.hash = `#/${path}`;
  },
  reload() {
    renderRoute();
  },
  signOut(message) {
    currentUser = null;
    config.clearToken();
    offline.setScope(null);
    renderLogin(message || "");
  },
};

function currentRouteName() {
  const raw = (window.location.hash || "#/dashboard").replace(/^#\/?/, "");
  const name = raw.split("?")[0] || "dashboard";
  return ROUTES[name] ? name : "dashboard";
}

/* ---------- login ---------- */

/* One plain GET, so the sign-in screen can say why it cannot reach the server
 * instead of only failing. No custom headers: this is a simple CORS request. */
async function probe(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${url}/api/health`, { signal: controller.signal, mode: "cors" });
    if (!res.ok) return `${url} answers with error ${res.status}. Is this the Fitter server?`;
    const data = await res.json().catch(() => null);
    if (data && data.status === "ok") return `Server found at ${url}. Sign in below.`;
    return `${url} answers, but it is not Fitter. Check the address.`;
  } catch {
    return `No answer from ${url}. Check the phone Wi-Fi, the address, and that the server is running.`;
  } finally {
    clearTimeout(timer);
  }
}

/* A home server usually listens on 8000. If the address has no port and gives no
 * answer, try 8000 once and keep it when it works. */
async function signIn(username, password) {
  try {
    return await api.post("/auth/login", { username, password });
  } catch (err) {
    const guess = err.status === 0 ? config.withPort(config.serverUrl(), 8000) : "";
    if (!guess) throw err;
    const before = config.serverUrl();
    config.saveServer(guess);
    try {
      return await api.post("/auth/login", { username, password });
    } catch (second) {
      config.saveServer(before);
      throw second;
    }
  }
}

function renderLogin(message) {
  clear(appRoot);
  viewEl = null;
  syncBar = null;
  navEls = [];
  offline.setScope(null);

  const username = h("input", {
    class: "input",
    name: "username",
    id: "login-username",
    autocomplete: "username",
    required: true,
    autocapitalize: "none",
    spellcheck: "false",
  });
  const password = h("input", {
    class: "input",
    name: "password",
    id: "login-password",
    type: "password",
    autocomplete: "current-password",
    required: true,
  });
  const error = h("p", {
    class: "tag tag--red",
    role: "alert",
    style: { display: message ? "block" : "none", "font-size": "0.8rem" },
  });
  if (message) error.textContent = message;

  const submit = h("button", { class: "button button--block", type: "submit" }, "Sign in");

  // The installed app has no server address baked in: ask for it once on this
  // device. The browser does not need it, so the fields stay hidden there.
  const server = config.isApp()
    ? h("input", {
        class: "input",
        name: "server",
        id: "login-server",
        type: "url",
        inputmode: "url",
        autocomplete: "url",
        autocapitalize: "none",
        spellcheck: "false",
        placeholder: "http://192.168.1.50:8000",
        value: config.serverUrl(),
        required: true,
      })
    : null;
  const syncCode = config.isApp()
    ? h("input", {
        class: "input",
        name: "syncCode",
        id: "login-sync-code",
        type: "text",
        autocapitalize: "none",
        spellcheck: "false",
        autocomplete: "off",
        placeholder: "SYNC_TOKEN from the server .env file",
        value: config.syncToken(),
      })
    : null;

  // A phone that cannot connect needs a clear reason, not a silent failure.
  const testLine = h("p", { class: "muted small", role: "status", style: { margin: "0.35rem 0 0" } });
  const testBtn = server
    ? h(
        "button",
        { class: "button button--white button--sm", type: "button", style: { "margin-top": "0.5rem" } },
        "Test connection"
      )
    : null;

  if (testBtn && testLine) {
    testBtn.addEventListener("click", async () => {
      const url = config.saveServer(server.value);
      if (!url) {
        testLine.textContent = "Enter the address first.";
        return;
      }
      testBtn.disabled = true;
      testLine.textContent = `Checking ${url} …`;
      testLine.textContent = await probe(url);
      testBtn.disabled = false;
    });
  }

  const form = h(
    "form",
    { class: "stack", novalidate: true },
    server
      ? h(
          "div",
          { class: "field" },
          h("label", { for: "login-server" }, "Server address"),
          server,
          h(
            "p",
            { class: "muted small", style: { margin: "0.35rem 0 0" } },
            "The address of your Fitter server, as you open it on a phone or laptop."
          ),
          testBtn,
          testLine
        )
      : null,
    syncCode
      ? h(
          "div",
          { class: "field" },
          h("label", { for: "login-sync-code" }, "Sync code"),
          syncCode,
          h(
            "p",
            { class: "muted small", style: { margin: "0.35rem 0 0" } },
            "The sync code is SYNC_TOKEN in the server .env file. It lets this phone copy data to and from the server."
          )
        )
      : null,
    h(
      "div",
      { class: "field" },
      h("label", { for: "login-username" }, "Username"),
      username
    ),
    h(
      "div",
      { class: "field" },
      h("label", { for: "login-password" }, "Password"),
      password
    ),
    error,
    submit
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (server && !config.saveServer(server.value)) {
      error.textContent = "Enter the address of your Fitter server.";
      error.style.display = "block";
      server.focus();
      return;
    }
    if (syncCode) config.saveSyncToken(syncCode.value);
    submit.disabled = true;
    submit.textContent = "Signing in…";
    try {
      currentUser = await signIn(username.value.trim(), password.value);
      offline.setScope(currentUser);
      error.style.display = "none";
      if (!window.location.hash || window.location.hash === "#/") {
        window.location.hash = "#/dashboard";
      }
      renderApp();
    } catch (err) {
      // A phone that cannot reach the server needs to see which address it tried.
      error.textContent = config.isApp()
        ? `${err.message} (server: ${config.serverUrl() || "not set"})`
        : err.message;
      error.style.display = "block";
      password.focus();
      password.select();
    } finally {
      submit.disabled = false;
      submit.textContent = "Sign in";
    }
  });

  appRoot.appendChild(
    h(
      "main",
      { class: "auth-screen" },
      h(
        "section",
        { class: "auth-card" },
        h(
          "div",
          { class: "brand" },
          h("span", { class: "brand-mark", "aria-hidden": "true" }, "F"),
          h(
            "span",
            {},
            h("span", { class: "brand-name" }, "Fitter"),
            h("span", { class: "brand-sub" }, "Family fitness log")
          )
        ),
        h("h1", {}, "Welcome back."),
        h(
          "p",
          { class: "auth-hero" },
          "Private training, nutrition and progress tracking for the household."
        ),
        form,
        h(
          "p",
          { class: "muted small", style: { "margin-top": "1rem", "margin-bottom": "0" } },
          `Accounts are created by the app owner in Settings. · Build ${config.APP_BUILD}`
        )
      )
    )
  );
  username.focus();
}

/* ---------- app shell ---------- */

function navLink(routeName, { mobile = false } = {}) {
  const route = ROUTES[routeName];
  return h(
    "a",
    {
      href: `#/${routeName}`,
      class: mobile ? "" : "nav-link",
      dataset: { route: routeName },
      "aria-label": mobile ? route.label : null,
    },
    h("span", { class: "nav-ico", "aria-hidden": "true" }, route.icon),
    h("span", {}, route.label)
  );
}

function renderApp() {
  clear(appRoot);
  navEls = [];

  const nav = Object.keys(ROUTES).map((name) => navLink(name));
  const bottom = BOTTOM_NAV.map((name) => navLink(name, { mobile: true }));

  const sidebar = h(
    "aside",
    { class: "sidebar" },
    h(
      "a",
      { class: "brand", href: "#/dashboard" },
      h("span", { class: "brand-mark", "aria-hidden": "true" }, "F"),
      h(
        "span",
        {},
        h("span", { class: "brand-name" }, "Fitter"),
        h("span", { class: "brand-sub" }, "Family fitness log")
      )
    ),
    h("nav", { class: "nav", "aria-label": "Main navigation" }, nav),
    h(
      "div",
      { class: "sidebar-footer" },
      h("div", { class: "user-line" }),
      h("div", { style: { "margin-top": "0.5rem" } }, `Self-hosted · ${config.APP_BUILD}`)
    )
  );

  const pageTitle = h("span", { class: "topbar-title" }, "Dashboard");
  const avatar = h("span", { class: "avatar", "aria-hidden": "true" }, "?");
  const topbar = h(
    "header",
    { class: "topbar" },
    pageTitle,
    h(
      "div",
      { class: "topbar-user" },
      h("span", { class: "user-name" }),
      h("a", { href: "#/profile", "aria-label": "Open your profile" }, avatar)
    )
  );

  syncBar = h("button", {
    class: "sync-bar",
    type: "button",
    hidden: true,
    "aria-label": "Open offline and sync status",
    onclick: () => ctx.navigate("settings"),
  });
  viewEl = h("main", { class: "view", id: "view", tabindex: "-1" });

  const moreBtn = h(
    "button",
    { class: "nav-more", type: "button", "aria-label": "Open all pages", "aria-haspopup": "dialog" },
    h("span", { class: "nav-ico", "aria-hidden": "true" }, "☰"),
    h("span", {}, "More")
  );
  moreBtn.addEventListener("click", () => openNavSheet(moreBtn));

  const bottomNav = h(
    "nav",
    { class: "bottomnav", "aria-label": "Primary navigation" },
    bottom,
    moreBtn
  );

  appRoot.append(
    h("div", { class: "shell" }, sidebar, h("div", { class: "main" }, topbar, syncBar, viewEl)),
    bottomNav
  );

  navEls = Array.from(appRoot.querySelectorAll("[data-route]"));
  document.title = `${ROUTES[currentRouteName()].title} · Fitter`;
  updateUserChrome();
  updateSyncBar();
  refreshQueue();
  if (config.isApp()) appsync.init();

  // Keep focus on the heading after route changes for screen readers
  renderRoute();
}

/* All pages, in a bottom sheet under a big Neubrutalist frame. */
function openNavSheet(trigger) {
  const current = currentRouteName();
  const links = Object.keys(ROUTES).map((name) => {
    const route = ROUTES[name];
    const link = h(
      "a",
      { href: `#/${name}`, class: "sheet-link", dataset: { route: name } },
      h("span", { class: "nav-ico", "aria-hidden": "true" }, route.icon),
      h("span", {}, route.label)
    );
    if (name === current) link.setAttribute("aria-current", "page");
    return link;
  });

  let closedByLink = false;
  const modal = openModal({
    title: "All pages",
    body: h("div", { class: "sheet-grid" }, links),
    onClose: () => {
      trigger?.setAttribute("aria-expanded", "false");
      // Do not put the focus ring back on "More" when a page was picked.
      if (!closedByLink) trigger?.focus();
    },
  });
  modal.dialog.classList.add("modal--sheet");
  trigger?.setAttribute("aria-expanded", "true");
  modal.dialog.addEventListener("click", (event) => {
    if (!event.target.closest("a")) return;
    closedByLink = true;
    modal.close();
  });
  (modal.dialog.querySelector('[aria-current="page"]') || modal.dialog).focus?.();
}

function updateUserChrome() {
  if (!currentUser || !appRoot.querySelector(".shell")) return;
  const name = currentUser.full_name || currentUser.username;
  const initials = (currentUser.full_name || currentUser.username)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  appRoot.querySelectorAll(".avatar").forEach((el) => {
    el.textContent = initials || "F";
  });
  appRoot.querySelectorAll(".user-name").forEach((el) => {
    el.textContent = name;
  });
  appRoot.querySelectorAll(".user-line").forEach((el) => {
    el.textContent = `${name} · @${currentUser.username}`;
  });
}

/* ---------- offline / sync status ---------- */

function updateSyncBar() {
  if (!syncBar) return;
  const waiting = syncState.pending + syncState.failed;
  let text = "";
  let kind = "";

  if (syncState.conflicts) {
    text = `${syncState.conflicts} change${syncState.conflicts === 1 ? " needs" : "s need"} review`;
    kind = "conflict";
  } else if (waiting) {
    text = `${waiting} change${waiting === 1 ? "" : "s"} waiting to sync`;
    kind = "pending";
  } else if (syncState.offline) {
    text = syncState.stale
      ? "Offline — showing saved data"
      : "Offline — changes are kept on this device";
    kind = "offline";
  }

  if (syncState.offline && kind === "pending") text = `Offline — ${text}`;
  syncBar.textContent = text;
  syncBar.dataset.kind = kind;
  syncBar.hidden = !text;
}

async function refreshQueue() {
  const summary = config.isApp() ? appsync.summary() : await offline.counts();
  Object.assign(syncState, summary, {
    offline: !navigator.onLine || Boolean(summary.offline),
  });
  updateSyncBar();
}

window.addEventListener("online", async () => {
  syncState.offline = false;
  syncState.stale = false;
  updateSyncBar();
  if (config.isApp()) {
    appsync.syncNow({ force: true });
    await refreshQueue();
    return;
  }
  await offline.syncNow();
  await refreshQueue();
});

window.addEventListener("fitter:local-write", () => {
  if (config.isApp()) refreshQueue();
});

window.addEventListener("offline", () => {
  syncState.offline = true;
  updateSyncBar();
});

window.addEventListener("fitter:queued", () => {
  refreshQueue();
});

window.addEventListener("fitter:queue-changed", (event) => {
  Object.assign(syncState, event.detail || {});
  updateSyncBar();
});

window.addEventListener("fitter:offline-read", () => {
  syncState.offline = !navigator.onLine;
  syncState.stale = true;
  updateSyncBar();
});

window.addEventListener("fitter:synced", async () => {
  await refreshQueue();
  // A queued change finally landed: show it, unless a dialog is open.
  if (currentUser && !document.querySelector("dialog[open]")) renderRoute();
});

async function renderRoute() {
  if (!currentUser || !viewEl) return;
  const name = currentRouteName();
  const route = ROUTES[name];
  const seq = (renderSeq += 1);

  appRoot.querySelector(".topbar-title").textContent = route.title;
  document.title = `${route.title} · Fitter`;
  for (const link of navEls) {
    if (link.dataset.route === name) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const moreBtn = appRoot.querySelector(".nav-more");
  if (moreBtn) {
    if (BOTTOM_NAV.includes(name)) moreBtn.removeAttribute("aria-current");
    else moreBtn.setAttribute("aria-current", "page");
  }

  // Every render gets a fresh container so overlapping renders cannot stack view content.
  const next = h("main", { class: "view", id: "view", tabindex: "-1" });
  viewEl.replaceWith(next);
  viewEl = next;

  next.dataset.loading = "1";
  try {
    await route.view(next, ctx);
    if (seq !== renderSeq) {
      next.remove();
      return;
    }
    delete next.dataset.loading;
    if (!next.firstChild) {
      next.appendChild(
        h(
          "div",
          { class: "card" },
          h("h2", {}, "Nothing to show"),
          h("p", { class: "muted" }, "This screen has no content. Try again."),
          h(
            "button",
            { class: "button button--sm", type: "button", onclick: () => renderRoute() },
            "Try again"
          )
        )
      );
    }
  } catch (err) {
    delete next.dataset.loading;
    if (seq !== renderSeq) return;
    if (err.status === 401) {
      // The session is gone: go back to sign-in instead of leaving a blank page.
      if (appRoot.querySelector(".shell")) {
        ctx.signOut("Your session has ended. Please sign in again.");
      }
      return;
    }
    const errorCard = h(
      "div",
      { class: "card card--red" },
      h("h2", {}, "Could not load this screen"),
      h("p", {}, err.message || "Unexpected error"),
      config.isApp()
        ? h(
            "p",
            { class: "muted small mono" },
            `Server: ${config.serverUrl() || "not set"} · Build ${config.APP_BUILD}`
          )
        : null,
      h(
        "button",
        { class: "button button--white", type: "button", onclick: () => renderRoute() },
        "Try again"
      )
    );
    clear(next);
    next.appendChild(errorCard);
  }
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", () => {
  if (currentUser) renderRoute();
});

window.addEventListener("fitter:signed-out", () => {
  currentUser = null;
  config.clearToken();
  renderLogin("Your session has ended. Please sign in again.");
});

/* ---------- boot ---------- */

function unreachableMessage() {
  return config.isApp()
    ? `Cannot reach ${config.serverUrl() || "the server"}. Check the address, the Wi-Fi and that the server is running.`
    : "Cannot reach the server. Check your connection.";
}

async function boot() {
  // Without a saved server address and session the app has nothing to ask for:
  // go straight to sign-in (asking the app's own files would return a web page).
  if (config.isApp() && (!config.serverUrl() || !config.token())) {
    renderLogin("");
    return;
  }
  try {
    currentUser = await api.get("/auth/me");
  } catch (err) {
    renderLogin(err.status === 0 ? unreachableMessage() : "");
    return;
  }
  if (!currentUser || currentUser.id == null) {
    // Defensive: an answer without a user is not a signed-in session.
    renderLogin("");
    return;
  }
  offline.setScope(currentUser);
  renderApp();
  if (config.isApp()) {
    appsync.init();
    appsync.syncNow().then(refreshQueue);
  } else {
    offline.syncNow().then(refreshQueue);
  }
}

// The installed app carries every file already, so it needs no service worker.
if ("serviceWorker" in navigator && !config.isApp()) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

boot();
