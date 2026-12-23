import * as api from "../api.js";
import {
  barChart,
  chartLegend,
  field,
  fmtDate,
  h,
  lineChart,
  nf,
  statBlock,
  todayISO,
  addDaysISO,
} from "../ui.js";

const RANGES = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "3 months", days: 90 },
  { label: "6 months", days: 180 },
  { label: "1 year", days: 365 },
  { label: "Custom", days: null },
];

export async function renderProgress(root, ctx) {
  let end = todayISO();
  let start = addDaysISO(end, -29);

  const chips = h("div", { class: "row", role: "group", "aria-label": "Report period" });
  const customRow = h("div", { class: "row", style: { display: "none" } });
  const content = h("div", { class: "stack" });

  const startInput = h("input", { class: "input", type: "date", value: start, max: end, "aria-label": "Start date" });
  const endInput = h("input", { class: "input", type: "date", value: end, max: todayISO(), "aria-label": "End date" });
  const applyBtn = h("button", { class: "button button--sm", type: "button" }, "Apply range");
  customRow.append(field("From", startInput), field("To", endInput), applyBtn);

  applyBtn.addEventListener("click", () => {
    if (!startInput.value || !endInput.value) return;
    start = startInput.value;
    end = endInput.value;
    load();
  });

  RANGES.forEach((range, index) => {
    const btn = h(
      "button",
      {
        class: "chip",
        type: "button",
        "aria-pressed": index === 1 ? "true" : "false",
      },
      range.label
    );
    btn.addEventListener("click", () => {
      chips.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
      btn.setAttribute("aria-pressed", "true");
      if (range.days === null) {
        customRow.style.display = "flex";
        return;
      }
      customRow.style.display = "none";
      end = todayISO();
      start = addDaysISO(end, -(range.days - 1));
      startInput.value = start;
      endInput.value = end;
      load();
    });
    chips.appendChild(btn);
  });

  async function load() {
    content.replaceChildren(h("p", { class: "muted" }, "Crunching the numbers…"));
    try {
      const data = await api.get(`/stats?start=${start}&end=${end}`);
      draw(data);
    } catch (err) {
      content.replaceChildren(h("p", { class: "tag tag--red" }, err.message));
    }
  }

  function draw(data) {
    const weightPoints = data.weight.series.map((p) => ({ value: p.weight, label: fmtDate(p.date) }));

    const weightCard = h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head" },
        h("h2", { class: "card-title" }, "Weight"),
        h(
          "span",
          { class: "tag tag--outline" },
          data.weight.change === 0
            ? "no change"
            : `${data.weight.change > 0 ? "+" : ""}${nf(data.weight.change, 1)} kg`
        )
      ),
      h(
        "div",
        { class: "row", style: { "align-items": "baseline", gap: "0.5rem" } },
        h("span", { class: "big-number" }, data.weight.current ? nf(data.weight.current, 1) : "—"),
        h("span", { class: "mono" }, "kg now")
      ),
      lineChart(weightPoints, { color: "black", height: 180, format: (v) => nf(v, 0) }),
      h(
        "p",
        { class: "mono small" },
        `Start ${data.weight.start ? `${nf(data.weight.start, 1)} kg` : "—"} · current ${
          data.weight.current ? `${nf(data.weight.current, 1)} kg` : "—"
        }`
      )
    );

    const nutritionCard = h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head" },
        h("h2", { class: "card-title" }, "Nutrition"),
        h("span", { class: "tag tag--yellow" }, `${data.nutrition.consistency}% days logged`)
      ),
      barChart(
        data.nutrition.series.map((d) => ({ label: fmtDate(d.date).replace(/\s/g, ""), value: d.calories })),
        { color: "yellow", height: 150 }
      ),
      h(
        "div",
        { class: "stat-row", style: { "margin-top": "0.75rem" } },
        statBlock("Avg calories", `${nf(data.nutrition.avg_calories)}`, "kcal / logged day"),
        statBlock("Avg protein", `${nf(data.nutrition.avg_protein)} g`, "per logged day"),
        statBlock("Avg carbs", `${nf(data.nutrition.avg_carbs)} g`, "per logged day"),
        statBlock("Avg fat", `${nf(data.nutrition.avg_fat)} g`, "per logged day")
      )
    );

    const volumeCard = h(
      "section",
      { class: "card" },
      h(
        "div",
        { class: "card-head" },
        h("h2", { class: "card-title" }, "Training volume"),
        h("span", { class: "tag tag--outline" }, `${nf(data.workouts.volume)} kg total`)
      ),
      barChart(
        data.workouts.per_day.map((d) => ({ label: fmtDate(d.date).replace(/\s/g, ""), value: d.volume })),
        { color: "blue", height: 150 }
      ),
      chartLegend([{ color: "blue", label: "Volume per workout day (kg)" }])
    );

    const workoutStats = h(
      "div",
      { class: "stat-row" },
      statBlock("Workouts", nf(data.workouts.count), `${nf(data.workouts.per_week, 1)} / week`),
      statBlock("Sets", nf(data.workouts.sets), `${nf(data.workouts.reps)} reps`),
      statBlock("Volume", `${nf(data.workouts.volume)} kg`, "completed sets"),
      statBlock("Avg session", `${nf(data.workouts.avg_duration, 0)} min`, "duration")
    );

    const muscleNames = {
      chest: "Chest",
      shoulders: "Shoulders",
      biceps: "Biceps",
      triceps: "Triceps",
      forearms: "Forearms",
      traps: "Traps",
      lats: "Lats",
      back: "Upper back",
      abs: "Abs",
      obliques: "Obliques",
      lower_back: "Lower back",
      quads: "Quadriceps",
      hamstrings: "Hamstrings",
      glutes: "Glutes",
      calves: "Calves",
      adductors: "Adductors",
    };

    const muscleCard = h(
      "section",
      { class: "card" },
      h("h2", { class: "card-title" }, "Muscle group focus"),
      data.workouts.muscles.length
        ? h(
            "div",
            { class: "stack", style: { "margin-top": "0.6rem" } },
            data.workouts.muscles.map((m) => {
              const max = Math.max(...data.workouts.muscles.map((x) => x.sets));
              return h(
                "div",
                { class: "progress-row" },
                h(
                  "div",
                  { class: "progress-label" },
                  h("span", {}, muscleNames[m.muscle] || m.muscle),
                  h("span", {}, `${m.sets} sets`)
                ),
                h(
                  "div",
                  { class: "progress" },
                  h("span", { class: "progress--green", style: { width: `${(m.sets / max) * 100}%` } })
                )
              );
            })
          )
        : h("p", { class: "muted", style: { "margin-top": "0.5rem" } }, "No sets logged in this period.")
    );

    const prCard = h(
      "section",
      { class: "card" },
      h("h2", { class: "card-title" }, "Personal records"),
      data.prs.length
        ? h(
            "div",
            { class: "table-wrap", style: { "margin-top": "0.6rem" } },
            h(
              "table",
              {},
              h(
                "thead",
                {},
                h("tr", {}, h("th", {}, "Exercise"), h("th", {}, "Best set"), h("th", {}, "Est. 1RM"), h("th", {}, "Date"))
              ),
              h(
                "tbody",
                {},
                data.prs.map((pr) =>
                  h(
                    "tr",
                    {},
                    h("td", {}, pr.exercise),
                    h("td", {}, `${nf(pr.max_weight, 1)} kg`),
                    h("td", {}, pr.est_1rm ? `${nf(pr.est_1rm, 1)} kg` : "—"),
                    h("td", { class: "mono small" }, pr.date ? fmtDate(pr.date) : "—")
                  )
                )
              )
            )
          )
        : h("p", { class: "muted", style: { "margin-top": "0.5rem" } }, "Log workouts to start setting records.")
    );

    content.replaceChildren(
      workoutStats,
      h("div", { class: "grid grid-2", style: { "align-items": "start" } }, weightCard, nutritionCard),
      h("div", { class: "grid grid-2", style: { "align-items": "start" } }, volumeCard, muscleCard),
      prCard
    );
  }

  root.append(
    h(
      "div",
      { class: "page-head" },
      h(
        "div",
        {},
        h("span", { class: "eyebrow" }, "Analytics"),
        h("h1", {}, "Progress"),
        h(
          "p",
          { class: "muted", style: { "margin-bottom": "0" } },
          `${fmtDate(start)} → ${fmtDate(end)}`
        )
      )
    ),
    h("div", { class: "stack" }, chips, customRow),
    content
  );

  await load();
}
