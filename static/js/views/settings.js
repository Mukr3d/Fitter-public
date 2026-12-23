import * as api from "../api.js";
import * as offline from "../offline.js";
import * as config from "../config.js";
import * as appsync from "../appsync.js";
import { confirmDialog, field, h, toast } from "../ui.js";

export async function renderSettings(root, ctx) {
  const user = ctx.user;

  /* ---------- password ---------- */
  const currentPw = h("input", { class: "input", type: "password", autocomplete: "current-password", required: true });
  const newPw = h("input", { class: "input", type: "password", autocomplete: "new-password", minlength: "8", required: true });
  const confirmPw = h("input", { class: "input", type: "password", autocomplete: "new-password", minlength: "8", required: true });
  const pwBtn = h("button", { class: "button", type: "submit" }, "Update password");

  const pwForm = h(
    "form",
    { class: "stack", novalidate: true },
    field("Current password", currentPw),
    field("New password (min 8 characters)", newPw),
    field("Repeat new password", confirmPw),
    pwBtn
  );

  pwForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (newPw.value !== confirmPw.value) {
      toast("New passwords do not match", "error");
      return;
    }
    pwBtn.disabled = true;
    try {
      await api.post("/auth/password", {
        current_password: currentPw.value,
        new_password: newPw.value,
      });
      toast("Password updated. Signing you out…", "success");
      setTimeout(() => ctx.signOut("Password changed. Please sign in again."), 800);
    } catch (err) {
      toast(err.message, "error");
      pwBtn.disabled = false;
    }
  });

  /* ---------- family members ---------- */
  const familySection = h("section", { class: "card" });

  async function drawFamily() {
    if (!user.is_owner) {
      familySection.replaceChildren(
        h("h2", { class: "card-title" }, "Family members"),
        h("p", { class: "muted", style: { "margin-top": "0.5rem" } }, "Only the app owner can manage accounts.")
      );
      return;
    }
    familySection.replaceChildren(h("h2", { class: "card-title" }, "Family members"), h("p", { class: "muted" }, "Loading…"));
    try {
      const users = await api.get("/users");
      const nameInput = h("input", { class: "input", placeholder: "Display name", required: true });
      const usernameInput = h("input", { class: "input", placeholder: "username", required: true, autocapitalize: "none" });
      const passwordInput = h("input", { class: "input", type: "text", placeholder: "temporary password", required: true });
      const createBtn = h("button", { class: "button button--yellow", type: "submit" }, "Create account");

      const createForm = h(
        "form",
        { class: "stack", novalidate: true },
        h("div", { class: "field-row" }, field("Display name", nameInput), field("Username", usernameInput), field("Password", passwordInput)),
        createBtn
      );

      createForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        createBtn.disabled = true;
        try {
          await api.post("/users", {
            username: usernameInput.value.trim(),
            password: passwordInput.value,
            full_name: nameInput.value.trim(),
            is_owner: false,
          });
          toast("Account created", "success");
          drawFamily();
        } catch (err) {
          toast(err.message, "error");
          createBtn.disabled = false;
        }
      });

      familySection.replaceChildren(
        h("h2", { class: "card-title" }, "Family members"),
        h("p", { class: "muted small" }, "Each account keeps its own private workouts, meals and measurements."),
        h(
          "div",
          { class: "list", style: { "margin": "0.75rem 0" } },
          users.map((u) =>
            h(
              "div",
              { class: "list-item" },
              h(
                "div",
                { class: "grow" },
                h("strong", {}, u.full_name || u.username),
                h("span", { class: "muted small mono" }, `@${u.username}${u.is_owner ? " · owner" : ""}`)
              ),
              h(
                "button",
                {
                  class: "button button--sm button--ghost",
                  type: "button",
                  onclick: async () => {
                    const pw = window.prompt(`New temporary password for @${u.username} (min 8 characters)`);
                    if (!pw) return;
                    try {
                      await api.post(`/users/${u.id}/password`, { password: pw });
                      toast("Password reset", "success");
                    } catch (err) {
                      toast(err.message, "error");
                    }
                  },
                },
                "Reset password"
              ),
              u.id === user.id
                ? null
                : h(
                    "button",
                    {
                      class: "icon-btn",
                      type: "button",
                      "aria-label": `Delete account ${u.username}`,
                      onclick: async () => {
                        if (!(await confirmDialog(`Delete @${u.username} and all of their data?`, { confirmLabel: "Delete account" }))) return;
                        try {
                          await api.del(`/users/${u.id}`);
                          toast("Account deleted", "success");
                          drawFamily();
                        } catch (err) {
                          toast(err.message, "error");
                        }
                      },
                    },
                    "✕"
                  )
            )
          )
        ),
        h("h3", { style: { "margin-bottom": "0.5rem" } }, "Add a family member"),
        createForm
      );
    } catch (err) {
      familySection.replaceChildren(h("p", { class: "tag tag--red" }, err.message));
    }
  }

  /* ---------- app section ---------- */
  const appInfo = config.isApp()
    ? h(
        "section",
        { class: "card" },
        h("h2", { class: "card-title" }, "This device"),
        h(
          "ul",
          { style: { "padding-left": "1.2rem", "margin": "0.5rem 0 0" } },
          h("li", {}, "All workouts, meals and weigh-ins are saved on this phone."),
          h("li", {}, "Everything works offline. Changes sync with your server when it is reachable."),
          h("li", {}, "Keep backups on the server — see the README for the backup command.")
        ),
        h(
          "p",
          { class: "mono small", style: { "margin-top": "0.75rem" } },
          navigator.onLine ? "● Online" : "● Offline — everything still works"
        )
      )
    : h(
        "section",
        { class: "card" },
        h("h2", { class: "card-title" }, "This device"),
        h(
          "ul",
          { style: { "padding-left": "1.2rem", "margin": "0.5rem 0 0" } },
          h("li", {}, "Add Fitter to your home screen from the browser menu for an app-like experience."),
          h("li", {}, "Data is stored on your own server, not in the browser."),
          h("li", {}, "Keep backups of the database — see the README for the backup command.")
        ),
        h(
          "p",
          { class: "mono small", style: { "margin-top": "0.75rem" } },
          navigator.onLine ? "● Online" : "● Offline — changes need a connection"
        )
      );

  /* ---------- offline queue ---------- */
  const syncSection = h("section", { class: "card" });

  function stateLabel(op) {
    if (op.state === "conflict") return "needs review";
    if (op.state === "failed") return "failed";
    return "waiting to sync";
  }

  function drawAppSync() {
    const st = appsync.status();
    const serverInput = h("input", {
      class: "input",
      type: "url",
      inputmode: "url",
      autocapitalize: "none",
      spellcheck: "false",
      value: config.serverUrl(),
      placeholder: "http://192.168.1.50:8000",
      "aria-label": "Server address",
    });
    const codeInput = h("input", {
      class: "input",
      type: "text",
      autocapitalize: "none",
      spellcheck: "false",
      autocomplete: "off",
      value: config.syncToken(),
      placeholder: "SYNC_TOKEN from the server .env file",
      "aria-label": "Sync code",
    });
    const syncBtn = h(
      "button",
      { class: "button button--sm button--yellow", type: "button", disabled: st.syncing },
      st.syncing ? "Syncing…" : "Sync now"
    );
    syncBtn.addEventListener("click", async () => {
      config.saveServer(serverInput.value);
      config.saveSyncToken(codeInput.value);
      syncBtn.disabled = true;
      syncBtn.textContent = "Syncing…";
      const result = await appsync.syncNow({ force: true });
      toast(
        result?.error
          ? result.error
          : result?.ok
            ? "Synced with the server"
            : "Sync did not run",
        result?.error ? "error" : "success"
      );
      drawSync();
    });

    let statusText = "Not synced yet.";
    if (st.error) statusText = st.error;
    else if (st.syncing) statusText = "Syncing…";
    else if (st.lastSync) statusText = `Last sync: ${new Date(st.lastSync).toLocaleString()}`;

    syncSection.replaceChildren(
      h(
        "div",
        { class: "card-head" },
        h("h2", { class: "card-title" }, "Offline & sync"),
        syncBtn
      ),
      h(
        "p",
        { class: "mono small" },
        navigator.onLine ? "● Online" : "● Offline — everything still works on this phone"
      ),
      h(
        "p",
        { class: "muted small" },
        "The app keeps a full copy of your data on this phone. It syncs with the server automatically when the server is reachable (same Wi-Fi, or the online copy over the internet)."
      ),
      st.error
        ? h("p", { class: "tag tag--red" }, st.error)
        : st.dirty
          ? h("p", { class: "mono small" }, "Changes on this phone are waiting to sync.")
          : null,
      h(
        "p",
        { class: "mono small", style: { "margin-top": "0.5rem" } },
        statusText
      ),
      h(
        "div",
        { class: "stack", style: { "margin-top": "0.75rem" } },
        field("Server address", serverInput),
        field("Sync code (SYNC_TOKEN on the server)", codeInput),
        h(
          "button",
          {
            class: "button button--sm",
            type: "button",
            onclick: () => {
              config.saveServer(serverInput.value);
              config.saveSyncToken(codeInput.value);
              toast("Server settings saved", "success");
              drawSync();
            },
          },
          "Save settings"
        )
      )
    );
  }

  async function drawSync() {
    if (config.isApp()) {
      drawAppSync();
      return;
    }
    const [ops, summary] = await Promise.all([offline.listQueue(), offline.counts()]);

    const syncBtn = h(
      "button",
      {
        class: "button button--sm button--yellow",
        type: "button",
        onclick: async () => {
          syncBtn.disabled = true;
          syncBtn.textContent = "Syncing…";
          const result = await offline.syncNow();
          syncBtn.disabled = false;
          syncBtn.textContent = "Sync now";
          toast(
            result?.offline
              ? "Still offline — changes stay on this device"
              : result?.applied
                ? `${result.applied} change${result.applied === 1 ? "" : "s"} synced`
                : "Nothing to send right now",
            result?.offline ? "info" : "success"
          );
          drawSync();
        },
      },
      "Sync now"
    );

    const rows = ops.map((op) =>
      h(
        "div",
        { class: "list-item" },
        h(
          "div",
          { class: "grow" },
          h("strong", {}, op.summary),
          h(
            "span",
            { class: "muted small mono" },
            `${new Date(op.createdAt).toLocaleString()} · ${stateLabel(op)}`
          ),
          op.error ? h("p", { class: "tag tag--red", style: { "margin-top": "0.35rem" } }, op.error) : null
        ),
        h(
          "div",
          { class: "row", style: { gap: "0.35rem" } },
          op.state === "conflict"
            ? h(
                "button",
                {
                  class: "button button--sm button--white",
                  type: "button",
                  onclick: async () => {
                    await offline.keepMine(op.id);
                    toast("Your version was sent", "success");
                    drawSync();
                  },
                },
                "Keep mine"
              )
            : null,
          h(
            "button",
            {
              class: "button button--sm button--ghost",
              type: "button",
              onclick: async () => {
                await offline.discard(op.id);
                toast("Change discarded", "info");
                drawSync();
              },
            },
            "Discard"
          )
        )
      )
    );

    syncSection.replaceChildren(
      ...[
      h(
        "div",
        { class: "card-head" },
        h("h2", { class: "card-title" }, "Offline & sync"),
        ops.length ? syncBtn : null
      ),
      h(
        "p",
        { class: "mono small" },
        navigator.onLine
          ? "● Online"
          : "● Offline — changes stay on this device until you reconnect"
      ),
      h(
        "p",
        { class: "muted small" },
        "Screens you have opened stay readable offline. Changes made offline are stored on this device and sent automatically when the connection returns."
      ),
      ops.length
        ? h("div", { class: "list", style: { margin: "0.75rem 0" } }, rows)
        : h("p", { class: "muted small" }, "Nothing waiting to sync."),
      summary.conflicts
        ? h(
            "p",
            { class: "tag tag--red" },
            `${summary.conflicts} change${summary.conflicts === 1 ? " was" : "s were"} built on an older version of the record. Keep yours or discard it.`
          )
        : null,
      ].filter(Boolean)
    );
  }

  function onQueueChanged() {
    if (!syncSection.isConnected) {
      for (const name of EVENTS) window.removeEventListener(name, onQueueChanged);
      return;
    }
    drawSync();
  }
  const EVENTS = [
    "fitter:queue-changed",
    "fitter:synced",
    "fitter:sync-status",
    "online",
    "offline",
  ];
  for (const name of EVENTS) window.addEventListener(name, onQueueChanged);

  const logout = h(
    "button",
    {
      class: "button button--ghost",
      type: "button",
      onclick: async () => {
        try {
          await api.post("/auth/logout");
        } catch {
          /* session may already be gone */
        }
        ctx.signOut();
      },
    },
    "Sign out"
  );

  const credits = h(
    "section",
    { class: "card" },
    h("h2", { class: "card-title" }, "Image credits"),
    h(
      "p",
      { class: "muted small", style: { "margin-top": "0.5rem" } },
      "Exercise demonstration photos come from the free-exercise-db project, released into the public domain (The Unlicense)."
    ),
    h(
      "p",
      { class: "muted small" },
      "The muscle plate is from OpenStax Anatomy and Physiology, licensed CC BY 4.0, via Wikimedia Commons."
    ),
    h(
      "div",
      { class: "row" },
      h(
        "a",
        { class: "button button--ghost button--sm", href: "https://github.com/yuhonas/free-exercise-db", target: "_blank", rel: "noreferrer" },
        "Exercise image source"
      ),
      h(
        "a",
        { class: "button button--ghost button--sm", href: "https://commons.wikimedia.org/wiki/File:Muscles_front_and_back.svg", target: "_blank", rel: "noreferrer" },
        "Anatomy plate source"
      )
    )
  );

  root.append(
    h(
      "div",
      { class: "page-head" },
      h(
        "div",
        {},
        h("span", { class: "eyebrow" }, "Settings"),
        h("h1", {}, "Account & family"),
        h("p", { class: "muted", style: { "margin-bottom": "0" } }, `Signed in as @${user.username}`)
      ),
      logout
    ),
    h(
      "div",
      { class: "grid grid-2", style: { "align-items": "start" } },
      h("section", { class: "card" }, h("h2", { class: "card-title" }, "Change password"), pwForm),
      appInfo
    ),
    familySection,
    syncSection,
    credits
  );

  await drawFamily();
  drawSync();
}
