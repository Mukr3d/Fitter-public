import * as api from "../api.js";
import * as offline from "../offline.js";
import {
  confirmDialog,
  emptyState,
  field,
  h,
  nf,
  openModal,
  relDay,
  select,
  toast,
} from "../ui.js";

/* ---------- rest timer ----------
 * The countdown is anchored to a wall-clock deadline instead of decrementing a
 * counter, so a throttled or suspended tab (phone screen locked) cannot drift:
 * each tick recomputes the remaining time, and on return to the foreground the
 * timer settles immediately. The deadline is mirrored into sessionStorage so a
 * reload mid-rest resumes instead of resetting.
 */

const REST_KEY = "fitter:restTimer";
const REST_DONE = "Rest done!";

let restState = null; // { endsAt, total, tickId }
let audioCtx = null;
let wakeLock = null;

function setTimerText(text) {
  const el = document.getElementById("rest-timer");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("timer--done", text === REST_DONE);
}

function releaseWakeLock() {
  if (!wakeLock) return;
  const lock = wakeLock;
  wakeLock = null;
  lock.release?.().catch(() => {});
}

async function requestWakeLock() {
  // Keep the screen awake for the length of the rest so the timer is never
  // suspended and the chime can actually play. Browsers drop the lock whenever
  // the page is hidden, so this is re-requested on visibilitychange.
  if (!("wakeLock" in navigator) || document.visibilityState !== "visible" || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener?.("release", () => {
      wakeLock = null;
    });
  } catch {
    wakeLock = null;
  }
}

function stopTimer() {
  if (restState?.tickId) clearInterval(restState.tickId);
  restState = null;
  try {
    sessionStorage.removeItem(REST_KEY);
  } catch {
    /* private mode: nothing to clear */
  }
  releaseWakeLock();
}

function ensureAudio() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}

function playChime() {
  // Two short sine blips, synthesised so there is no audio file to load or cache.
  const ctx = ensureAudio();
  if (!ctx) return;
  const start = ctx.currentTime;
  [
    [880, 0],
    [1174.66, 0.18],
  ].forEach(([freq, offset]) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start + offset);
    gain.gain.exponentialRampToValueAtTime(0.12, start + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.32);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start + offset);
    osc.stop(start + offset + 0.36);
  });
  navigator.vibrate?.([140, 90, 140]);
}

function finishRest({ chime = true } = {}) {
  stopTimer();
  setTimerText(REST_DONE);
  if (!chime) return;
  playChime();
  toast("Rest finished — next set", "success");
}

function tickRest() {
  if (!restState) return;
  const left = Math.ceil((restState.endsAt - Date.now()) / 1000);
  if (left <= 0) {
    finishRest();
    return;
  }
  setTimerText(`${left}s`);
}

function startRest(seconds) {
  const total = Math.round(Number(seconds)) || 60;
  ensureAudio(); // the tap that starts the rest unlocks later playback
  stopTimer();
  restState = { endsAt: Date.now() + total * 1000, total, tickId: null };
  try {
    sessionStorage.setItem(REST_KEY, JSON.stringify({ endsAt: restState.endsAt, total }));
  } catch {
    /* storage full or blocked: the timer still runs for this page */
  }
  setTimerText(`${total}s`);
  requestWakeLock();
  restState.tickId = setInterval(tickRest, 250);
}

function restoreRest() {
  if (restState) {
    // Already ticking: re-render only replaced the DOM node.
    tickRest();
    requestWakeLock();
    return;
  }
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(REST_KEY) || "null");
  } catch {
    saved = null;
  }
  if (!saved || !Number.isFinite(saved.endsAt)) {
    setTimerText("—");
    return;
  }
  if (saved.endsAt - Date.now() <= 0) {
    finishRest({ chime: false });
    return;
  }
  restState = { endsAt: saved.endsAt, total: saved.total || 60, tickId: null };
  tickRest();
  requestWakeLock();
  restState.tickId = setInterval(tickRest, 250);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !restState) return;
  requestWakeLock();
  tickRest(); // settle any seconds that passed while the page was suspended
});

function openExercisePicker(onPick, { title = "Add exercise" } = {}) {
  const search = h("input", {
    class: "input",
    type: "search",
    placeholder: "Search exercises…",
    "aria-label": "Search exercises",
  });
  const results = h("div", { class: "list", style: { "max-height": "340px", overflow: "auto" } });
  const modal = openModal({ title, body: h("div", { class: "stack" }, field("Find exercise", search), results) });

  let timer;
  async function run() {
    results.replaceChildren(h("p", { class: "muted" }, "Searching…"));
    const term = search.value.trim();
    try {
      let exercises;
      try {
        exercises = await api.get(`/exercises?q=${encodeURIComponent(term)}`);
      } catch (err) {
        // Offline: filter the full list this device saved for the picker itself.
        const saved = await offline.cacheGet("/exercises?q=");
        if (!saved) throw err;
        const needle = term.toLowerCase();
        exercises = (saved.data || []).filter((ex) =>
          [ex.name, ex.muscle, ex.equipment, ex.type].some((value) =>
            String(value || "").toLowerCase().includes(needle)
          )
        );
      }
      results.replaceChildren();
      if (!exercises.length) {
        results.appendChild(h("p", { class: "muted" }, "No exercises match that search."));
        return;
      }
      for (const ex of exercises.slice(0, 30)) {
        results.appendChild(
          h(
            "button",
            {
              type: "button",
              class: "list-item",
              style: {
                width: "100%",
                background: "none",
                border: "none",
                borderBottom: "3px solid #000",
                textAlign: "left",
                cursor: "pointer",
                padding: "0.6rem 0",
              },
              onclick: () => {
                modal.close();
                onPick(ex);
              },
            },
            h(
              "span",
              { class: "grow" },
              h("strong", {}, ex.name),
              h("span", { class: "muted small mono" }, `${ex.muscle} · ${ex.equipment} · ${ex.type}`)
            ),
            h("span", { class: "tag" }, ex.difficulty)
          )
        );
      }
    } catch (err) {
      results.replaceChildren(h("p", { class: "tag tag--red" }, err.message));
    }
  }
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  });
  run();
  search.focus();
  return modal;
}

export async function renderWorkouts(root, ctx) {
  // A workout started offline lives on this device only until its queued create
  // lands on the server, so the draft takes precedence while it exists.
  const draft = await offline.draftGet();
  if (draft) {
    renderActive(root, ctx, draft);
    return;
  }
  const active = await api.get("/sessions/active");
  if (active) {
    renderActive(root, ctx, active);
    return;
  }
  stopTimer();

  const [routines, sessions] = await Promise.all([
    api.get("/routines"),
    api.get("/sessions?limit=20"),
  ]);

  async function startSession(routineId, name) {
    try {
      const routine = routineId != null ? routines.find((item) => item.id === routineId) : null;
      const res = await api.post("/sessions", { routine_id: routineId ?? null, name: name || null });
      if (res?.queued) {
        // No server id yet: keep the workout here and render it from the draft.
        await offline.draftPut(draftFor(name || routine?.name || "Workout", routine));
        toast("Offline — workout started on this device, it syncs later", "success");
        ctx.reload();
        return;
      }
      toast("Workout started", "success");
      ctx.reload();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  const header = h(
    "div",
    { class: "page-head" },
    h(
      "div",
      {},
      h("span", { class: "eyebrow" }, "Training"),
      h("h1", {}, "Workouts"),
      h("p", { class: "muted", style: { "margin-bottom": "0" } }, "Start a routine or log a free session.")
    ),
    h(
      "div",
      { class: "row" },
      h(
        "button",
        { class: "button button--yellow", type: "button", onclick: () => startSession(null, "Workout") },
        "▶ Empty workout"
      ),
      h(
        "button",
        { class: "button button--ghost", type: "button", onclick: () => openRoutineEditor(ctx) },
        "＋ New routine"
      )
    )
  );

  const routineCards = routines.length
    ? h(
        "div",
        { class: "grid grid-2" },
        routines.map((routine) =>
          h(
            "section",
            { class: "card" },
            h(
              "div",
              { class: "card-head" },
              h("h2", { class: "card-title" }, routine.name),
              h("span", { class: "tag" }, `${routine.exercises.length} exercises`)
            ),
            routine.description
              ? h("p", { class: "muted small" }, routine.description)
              : null,
            h(
              "div",
              { class: "pill-row", style: { "margin-bottom": "0.75rem" } },
              routine.exercises.slice(0, 4).map((item) =>
                h("span", { class: "tag tag--outline" }, item.exercise.name)
              ),
              routine.exercises.length > 4
                ? h("span", { class: "tag tag--outline" }, `+${routine.exercises.length - 4}`)
                : null
            ),
            h(
              "div",
              { class: "row" },
              h(
                "button",
                { class: "button button--sm", type: "button", onclick: () => startSession(routine.id, routine.name) },
                "▶ Start"
              ),
              h(
                "button",
                { class: "button button--sm button--ghost", type: "button", onclick: () => openRoutineEditor(ctx, routine) },
                "Edit"
              ),
              h(
                "button",
                {
                  class: "icon-btn",
                  type: "button",
                  "aria-label": `Delete routine ${routine.name}`,
                  onclick: async () => {
                    if (!(await confirmDialog(`Delete the routine "${routine.name}"?`))) return;
                    await api.del(`/routines/${routine.id}`);
                    toast("Routine deleted", "success");
                    ctx.reload();
                  },
                },
                "✕"
              )
            )
          )
        )
      )
    : emptyState("No routines yet. Create one to plan your training week.", "Create a routine", () => openRoutineEditor(ctx));

  const history = sessions.length
    ? h(
        "div",
        { class: "list" },
        sessions.map((s) =>
          h(
            "button",
            {
              type: "button",
              class: "list-item",
              style: {
                width: "100%",
                background: "none",
                border: "none",
                borderBottom: "3px solid #000",
                textAlign: "left",
                cursor: "pointer",
                padding: "0.7rem 0",
              },
              onclick: () => openSessionDetail(s.id),
            },
            h(
              "span",
              { class: "grow" },
              h("strong", {}, s.name),
              h("span", { class: "muted small mono" }, `${relDay(s.date)} · ${s.sets} sets · ${s.exercise_count} exercises`)
            ),
            s.finished ? h("span", { class: "tag" }, `${nf(s.volume)} kg`) : h("span", { class: "tag tag--red" }, "Unfinished")
          )
        )
      )
    : emptyState("No workouts logged yet.");

  root.append(
    header,
    h("section", { class: "stack" }, h("h2", {}, "Your routines"), routineCards),
    h("section", { class: "stack" }, h("h2", {}, "History"), h("div", { class: "card" }, history))
  );
}

async function openSessionDetail(sessionId) {
  const session = await api.get(`/sessions/${sessionId}`);
  const body = h("div", { class: "stack" });
  body.appendChild(
    h(
      "div",
      { class: "row" },
      h("span", { class: "tag" }, relDay(session.date)),
      h("span", { class: "tag tag--outline" }, `${nf(session.volume)} kg volume`),
      h("span", { class: "tag tag--outline" }, `${session.set_count} sets`),
      session.finished ? null : h("span", { class: "tag tag--red" }, "unfinished")
    )
  );
  for (const item of session.exercises) {
    body.appendChild(
      h(
        "div",
        {},
        h("h3", { style: { "margin-bottom": "0.35rem" } }, item.exercise.name),
        item.sets.length
          ? h(
              "div",
              { class: "table-wrap" },
              h(
                "table",
                {},
                h("thead", {}, h("tr", {}, h("th", {}, "Set"), h("th", {}, "Weight"), h("th", {}, "Reps"), h("th", {}, "Volume"))),
                h(
                  "tbody",
                  {},
                  item.sets.map((s) =>
                    h(
                      "tr",
                      {},
                      h("td", {}, s.set_number),
                      h("td", {}, `${nf(s.weight, 1)} kg`),
                      h("td", {}, s.reps),
                      h("td", {}, `${nf(s.volume)} kg`)
                    )
                  )
                )
              )
            )
          : h("p", { class: "muted small" }, "No sets recorded.")
      )
    );
  }
  if (session.note) body.appendChild(h("p", { class: "muted" }, session.note));
  openModal({ title: session.name, body });
}

function openRoutineEditor(ctx, routine = null) {
  const state = routine
    ? routine.exercises.map((item) => ({
        exercise_id: item.exercise_id,
        name: item.exercise.name,
        target_sets: item.target_sets,
        target_reps: item.target_reps,
        rest_seconds: item.rest_seconds,
      }))
    : [];

  const name = h("input", { class: "input", required: true, value: routine?.name || "", placeholder: "e.g. Push day" });
  const description = h("textarea", { class: "textarea", placeholder: "Optional notes about this routine" });
  description.value = routine?.description || "";
  const list = h("div", { class: "stack" });

  function renderList() {
    list.replaceChildren();
    if (!state.length) {
      list.appendChild(h("p", { class: "muted small" }, "No exercises yet. Add some below."));
      return;
    }
    state.forEach((item, index) => {
      const sets = h("input", {
        class: "input",
        type: "number",
        min: "1",
        max: "20",
        value: item.target_sets,
        "aria-label": `Target sets for ${item.name}`,
        onchange: (e) => {
          item.target_sets = Math.max(1, Number(e.target.value) || 1);
        },
      });
      const reps = h("input", {
        class: "input",
        type: "number",
        min: "1",
        max: "100",
        value: item.target_reps,
        "aria-label": `Target reps for ${item.name}`,
        onchange: (e) => {
          item.target_reps = Math.max(1, Number(e.target.value) || 1);
        },
      });
      const rest = h("input", {
        class: "input",
        type: "number",
        min: "0",
        max: "900",
        step: "15",
        value: item.rest_seconds,
        "aria-label": `Rest seconds for ${item.name}`,
        onchange: (e) => {
          item.rest_seconds = Math.max(0, Number(e.target.value) || 0);
        },
      });

      list.appendChild(
        h(
          "div",
          { class: "card", style: { padding: "0.7rem", "box-shadow": "4px 4px 0 #000" } },
          h(
            "div",
            { class: "row row--between" },
            h("strong", {}, `${index + 1}. ${item.name}`),
            h(
              "div",
              { class: "row", style: { gap: "0.25rem" } },
              h(
                "button",
                {
                  class: "icon-btn",
                  type: "button",
                  "aria-label": `Move ${item.name} up`,
                  disabled: index === 0,
                  onclick: () => {
                    [state[index - 1], state[index]] = [state[index], state[index - 1]];
                    renderList();
                  },
                },
                "↑"
              ),
              h(
                "button",
                {
                  class: "icon-btn",
                  type: "button",
                  "aria-label": `Move ${item.name} down`,
                  disabled: index === state.length - 1,
                  onclick: () => {
                    [state[index + 1], state[index]] = [state[index], state[index + 1]];
                    renderList();
                  },
                },
                "↓"
              ),
              h(
                "button",
                {
                  class: "icon-btn",
                  type: "button",
                  "aria-label": `Remove ${item.name}`,
                  onclick: () => {
                    state.splice(index, 1);
                    renderList();
                  },
                },
                "✕"
              )
            )
          ),
          h(
            "div",
            { class: "field-row", style: { "margin-top": "0.5rem" } },
            field("Sets", sets),
            field("Reps", reps),
            field("Rest (s)", rest)
          )
        )
      );
    });
  }

  const addBtn = h(
    "button",
    { class: "button button--ghost button--block", type: "button" },
    "＋ Add exercise"
  );
  addBtn.addEventListener("click", () => {
    openExercisePicker((ex) => {
      state.push({ exercise_id: ex.id, name: ex.name, target_sets: 3, target_reps: 10, rest_seconds: 90 });
      renderList();
    });
  });

  const save = h("button", { class: "button", type: "submit" }, routine ? "Save routine" : "Create routine");
  const cancel = h("button", { class: "button button--ghost", type: "button" }, "Cancel");

  const form = h(
    "form",
    { class: "stack", novalidate: true },
    field("Routine name", name),
    field("Description", description),
    h("div", { class: "stack" }, h("span", { class: "label" }, "Exercises"), list),
    addBtn,
    h("div", { class: "modal-foot", style: { padding: "0.5rem 0 0", border: "none" } }, cancel, save)
  );

  const modal = openModal({ title: routine ? "Edit routine" : "New routine", body: form });
  renderList();
  cancel.addEventListener("click", () => modal.close());

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!name.value.trim()) {
      toast("Give the routine a name", "error");
      return;
    }
    save.disabled = true;
    const payload = {
      name: name.value.trim(),
      description: description.value.trim(),
      exercises: state.map((item) => ({
        exercise_id: item.exercise_id,
        target_sets: item.target_sets,
        target_reps: item.target_reps,
        rest_seconds: item.rest_seconds,
      })),
    };
    try {
      if (routine) await api.put(`/routines/${routine.id}`, payload);
      else await api.post("/routines", payload);
      modal.close();
      toast("Routine saved", "success");
      ctx.reload();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      save.disabled = false;
    }
  });
  name.focus();
}

/* ---------- offline workout draft ----------
 * Mirrors the shape the server sends for an active session, so the same screen
 * renders it: exercise cards, weight/reps fields, the sets table and the rest
 * timer. Queued writes are recorded here too, so the screen stays truthful
 * until the queue reaches the server.
 */

function todayIso() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function draftFor(name, routine) {
  return {
    id: offline.newLocalId(),
    name,
    date: todayIso(),
    routine_id: routine ? routine.id : null,
    note: "",
    finished: false,
    set_count: 0,
    volume: 0,
    exercises: (routine?.exercises || []).map((item) => ({
      exercise: item.exercise,
      sets: [],
      target: {
        sets: item.target_sets,
        reps: item.target_reps,
        rest_seconds: item.rest_seconds,
      },
      previous: null,
      pr: null,
    })),
  };
}

async function updateDraft(mutate) {
  const draft = await offline.draftGet();
  if (!draft) return null;
  mutate(draft);
  let volume = 0;
  for (const item of draft.exercises) {
    item.sets.forEach((set, index) => {
      set.set_number = index + 1;
      if (set.completed) volume += (set.weight || 0) * (set.reps || 0);
    });
  }
  draft.volume = Math.round(volume * 10) / 10;
  draft.set_count = draft.exercises.reduce(
    (count, item) => count + item.sets.filter((set) => set.completed).length,
    0
  );
  return offline.draftPut(draft);
}

async function recordLocalSet(exercise, { weight, reps, completed, opId = null }) {
  return updateDraft((draft) => {
    let card = draft.exercises.find((item) => item.exercise.id === exercise.id);
    if (!card) {
      card = { exercise, sets: [], target: null, previous: null, pr: null };
      draft.exercises.push(card);
    }
    card.sets.push({
      id: offline.newLocalId(),
      opId,
      exercise_id: exercise.id,
      set_number: card.sets.length + 1,
      weight,
      reps,
      completed,
      volume: Math.round((weight || 0) * (reps || 0) * 10) / 10,
    });
  });
}

function renderActive(root, ctx, session) {
  const exerciseCards = session.exercises.map((item) => {
    const ex = item.exercise;
    const lastSet = item.sets[item.sets.length - 1];

    const weight = h("input", {
      class: "input",
      type: "number",
      step: "0.5",
      min: "0",
      value: lastSet ? lastSet.weight : "",
      placeholder: "kg",
      "aria-label": `Weight for ${ex.name}`,
      inputmode: "decimal",
    });
    const reps = h("input", {
      class: "input",
      type: "number",
      min: "0",
      max: "500",
      value: lastSet ? lastSet.reps : item.target?.reps || 10,
      "aria-label": `Reps for ${ex.name}`,
      inputmode: "numeric",
    });

    const addSet = h("button", { class: "button button--sm", type: "button" }, "＋ Set");
    addSet.addEventListener("click", async () => {
      addSet.disabled = true;
      const logged = { weight: Number(weight.value) || 0, reps: Number(reps.value) || 0, completed: true };
      try {
        const res = await api.post(`/sessions/${session.id}/sets`, { exercise_id: ex.id, ...logged });
        if (res?.queued) {
          await recordLocalSet(ex, { ...logged, opId: res.op ? res.op.id : null });
        }
        startRest(item.target?.rest_seconds || 90);
        ctx.reload();
      } catch (err) {
        toast(err.message, "error");
        addSet.disabled = false;
      }
    });

    return h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head" },
        h(
          "div",
          {},
          h("h2", { class: "card-title" }, ex.name),
          h(
            "span",
            { class: "muted small mono" },
            [ex.muscle, ex.equipment, ex.type].filter(Boolean).join(" · ")
          )
        ),
        h(
          "div",
          { class: "row", style: { gap: "0.3rem" } },
          item.pr ? h("span", { class: "tag tag--yellow" }, `PR ${nf(item.pr.max_weight, 1)} kg`) : null,
          h("span", { class: "tag tag--outline" }, `${item.sets.length}/${item.target?.sets || "—"} sets`)
        )
      ),
      item.previous
        ? h(
            "p",
            { class: "mono small", style: { background: "#FFF9C4", padding: "0.35rem 0.5rem", border: "2px solid #000" } },
            `Last time (${item.previous.date}): ${item.previous.sets
              .map((s) => `${nf(s.weight, 1)}×${s.reps}`)
              .join(" · ")}`
          )
        : h("p", { class: "muted small" }, "First time logging this exercise."),
      item.sets.length
        ? h(
            "div",
            { class: "table-wrap", style: { "margin-top": "0.5rem" } },
            h(
              "table",
              {},
              h(
                "thead",
                {},
                h("tr", {}, h("th", {}, "Set"), h("th", {}, "Weight"), h("th", {}, "Reps"), h("th", {}, "Volume"), h("th", {}, ""))
              ),
              h(
                "tbody",
                {},
                item.sets.map((s) =>
                  h(
                    "tr",
                    {},
                    h("td", {}, s.set_number),
                    h("td", {}, `${nf(s.weight, 1)} kg`),
                    h("td", {}, s.reps),
                    h("td", {}, `${nf(s.volume)} kg`),
                    h(
                      "td",
                      {},
                      h(
                        "button",
                        {
                          class: "icon-btn",
                          type: "button",
                          "aria-label": `Delete set ${s.set_number} of ${ex.name}`,
                          onclick: async () => {
                            if (offline.isLocalId(s.id)) {
                              // Never sent: drop the queued write and the local row together.
                              if (s.opId) await offline.discard(s.opId);
                              await updateDraft((draft) => {
                                const card = draft.exercises.find((it) => it.exercise.id === ex.id);
                                if (card) card.sets = card.sets.filter((entry) => entry.id !== s.id);
                              });
                              ctx.reload();
                              return;
                            }
                            await api.del(`/sets/${s.id}`);
                            ctx.reload();
                          },
                        },
                        "✕"
                      )
                    )
                  )
                )
              )
            )
          )
        : null,
      h(
        "div",
        { class: "row", style: { "margin-top": "0.6rem", "align-items": "flex-end" } },
        h("div", { class: "field", style: { width: "110px" } }, h("label", {}, "Weight"), weight),
        h("div", { class: "field", style: { width: "90px" } }, h("label", {}, "Reps"), reps),
        addSet
      )
    );
  });

  const finishBtn = h(
    "button",
    { class: "button button--green", type: "button" },
    "Finish workout ✓"
  );
  finishBtn.addEventListener("click", async () => {
    if (!(await confirmDialog("Finish and save this workout?", { confirmLabel: "Finish", danger: false }))) return;
    const res = await api.patch(`/sessions/${session.id}`, { finished: true });
    // The queued finish is rewritten to the real id on sync; the draft is done.
    if (res?.queued) await offline.draftClear();
    toast("Workout saved", "success");
    ctx.reload();
  });

  const addExercise = h(
    "button",
    { class: "button button--yellow button--block", type: "button" },
    "＋ Add exercise"
  );
  addExercise.addEventListener("click", () => {
    openExercisePicker(async (ex) => {
      try {
        const blank = { weight: 0, reps: 0, completed: false };
        const res = await api.post(`/sessions/${session.id}/sets`, { exercise_id: ex.id, ...blank });
        if (res?.queued) {
          await recordLocalSet(ex, { ...blank, opId: res.op ? res.op.id : null });
        }
        ctx.reload();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  });

  const noteInput = h("textarea", { class: "textarea", placeholder: "Session notes (optional)" });
  noteInput.value = session.note || "";
  const saveNote = h(
    "button",
    { class: "button button--sm button--ghost", type: "button", onclick: async () => {
      const res = await api.patch(`/sessions/${session.id}`, { note: noteInput.value });
      if (res?.queued) await updateDraft((draft) => { draft.note = noteInput.value; });
      toast("Note saved", "success");
    } },
    "Save note"
  );

  root.append(
    h(
      "div",
      { class: "page-head" },
      h(
        "div",
        {},
        h("span", { class: "eyebrow" }, `In progress · ${relDay(session.date)}`),
        h("h1", {}, session.name),
        h(
          "p",
          { class: "muted", style: { "margin-bottom": "0" } },
          `${session.set_count} sets · ${nf(session.volume)} kg volume`
        )
      ),
      h(
        "div",
        { class: "row" },
        h(
          "button",
          {
            class: "button button--ghost button--sm",
            type: "button",
            onclick: async () => {
              if (!(await confirmDialog("Discard this workout and all its sets?", { confirmLabel: "Discard" }))) return;
              if (offline.isLocalId(session.id)) {
                // Never reached the server: nothing to delete there.
                await offline.dropLocalSession(session.id);
                toast("Workout discarded", "success");
                ctx.reload();
                return;
              }
              await api.del(`/sessions/${session.id}`);
              toast("Workout discarded", "success");
              ctx.reload();
            },
          },
          "Discard"
        ),
        finishBtn
      )
    ),
    h(
      "div",
      { class: "card card--yellow", id: "rest-card" },
      h(
        "div",
        { class: "row row--between" },
        h(
          "div",
          {},
          h("div", { class: "eyebrow" }, "Rest timer"),
          h("div", { class: "timer", id: "rest-timer", "aria-live": "polite" }, "—")
        ),
        h(
          "div",
          { class: "row" },
          [60, 90, 120, 180].map((sec) =>
            h(
              "button",
              { class: "chip", type: "button", onclick: () => startRest(sec) },
              `${sec}s`
            )
          ),
          h(
            "button",
            { class: "chip", type: "button", onclick: () => { stopTimer(); setTimerText("—"); } },
            "Reset"
          )
        )
      )
    ),
    h("div", { class: "stack" }, exerciseCards.length ? exerciseCards : h("p", { class: "muted" }, "No exercises yet.")),
    addExercise,
    h("section", { class: "card" }, h("h2", { class: "card-title" }, "Notes"), noteInput, h("div", { class: "row" }, saveNote))
  );

  restoreRest();
}
