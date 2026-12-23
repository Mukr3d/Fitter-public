import * as api from "../api.js";
import {
  barChart,
  h,
  lineChart,
  nf,
  openModal,
  progressBar,
  relDay,
  statBlock,
  toast,
} from "../ui.js";
import { openWeightModal } from "./common.js";

export async function renderDashboard(root, ctx) {
  const data = await api.get("/dashboard");
  const user = ctx.user;
  const name = (user.full_name || user.username).split(" ")[0];
  const target = data.targets;
  const totals = data.totals;
  const remaining = Math.max(0, target.calories - totals.calories);
  const caloriePct = target.calories ? Math.min(100, (totals.calories / target.calories) * 100) : 0;

  const greeting =
    new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 18 ? "Good afternoon" : "Good evening";

  const quickActions = h(
    "div",
    { class: "row" },
    h(
      "a",
      { class: "button button--white", href: "#/nutrition" },
      "＋ Log food"
    ),
    h(
      "button",
      { class: "button button--white", type: "button", onclick: () => openWeightModal(ctx) },
      "⚖ Log weight"
    ),
    h(
      "a",
      { class: "button", href: "#/workouts" },
      "▶ Start workout"
    )
  );

  const hero = h(
    "section",
    { class: "hero", "aria-labelledby": "dash-greeting" },
    h(
      "div",
      { class: "row row--between" },
      h("span", { class: "eyebrow" }, `${relDay(data.date)} · ${user.targets?.goal_label || "Maintenance"}`),
      h("span", { class: "tag" }, `${data.week.filter((d) => d.calories > 0).length}/7 days logged`)
    ),
    h("h1", { id: "dash-greeting" }, `${greeting}, ${name}.`),
    h(
      "div",
      { class: "grid grid-2", style: { "align-items": "end", gap: "1rem" } },
      h(
        "div",
        {},
        h("div", { class: "eyebrow" }, "Calories today"),
        h(
          "div",
          { class: "row", style: { "align-items": "baseline", gap: "0.5rem" } },
          h("span", { class: "big-number" }, nf(totals.calories)),
          h("span", { class: "mono" }, `/ ${nf(target.calories)} kcal`)
        ),
        h(
          "div",
          { class: "progress", style: { "margin-top": "0.5rem" }, role: "progressbar", "aria-label": "Calorie progress", "aria-valuemin": "0", "aria-valuemax": String(Math.round(target.calories)), "aria-valuenow": String(Math.round(totals.calories)) },
          h("span", { class: "progress--red", style: { width: `${caloriePct}%` } })
        ),
        h(
          "p",
          { class: "mono small", style: { "margin-top": "0.4rem", "margin-bottom": "0" } },
          `${nf(remaining)} kcal left · ${nf(totals.protein)} g protein`
        )
      ),
      h(
        "div",
        { class: "stack" },
        progressBar("Protein", totals.protein, target.protein, "green"),
        progressBar("Carbs", totals.carbs, target.carbs, "blue"),
        progressBar("Fat", totals.fat, target.fat, "orange")
      )
    ),
    h("div", { class: "hr" }),
    quickActions,
    target.calories === 0
      ? h(
          "p",
          { style: { "margin-top": "0.6rem", "margin-bottom": "0" } },
          "Targets are 0 until your profile is complete. ",
          h("a", { href: "#/profile" }, "Add birth date, height and weight")
        )
      : null
  );

  const weightCard = h(
    "section",
    { class: "card" },
    h(
      "div",
      { class: "card-head" },
      h("h2", { class: "card-title" }, "Body weight"),
      h(
        "button",
        { class: "button button--sm button--ghost", type: "button", onclick: () => openWeightModal(ctx) },
        "Log"
      )
    ),
    data.weight.current
      ? h(
          "div",
          {},
          h(
            "div",
            { class: "row", style: { "align-items": "baseline", gap: "0.5rem" } },
            h("span", { class: "big-number" }, nf(data.weight.current, 1)),
            h("span", { class: "mono" }, "kg")
          ),
          h(
            "p",
            { class: "mono small" },
            data.weight.change_30d === 0
              ? "No change in the last 30 days"
              : `${data.weight.change_30d > 0 ? "▲ +" : "▼ −"}${nf(
                  Math.abs(data.weight.change_30d),
                  1
                )} kg in 30 days`
          ),
          lineChart(
            data.weight.series.map((p) => ({ value: p.weight, label: p.date.slice(5) })),
            { color: "black", height: 130, format: (v) => `${nf(v, 0)}` }
          )
        )
      : h(
          "p",
          { class: "muted" },
          "No weight logged yet. Add your first entry to start the progress chart."
        )
  );

  const weekCard = h(
    "section",
    { class: "card" },
    h(
      "div",
      { class: "card-head" },
      h("h2", { class: "card-title" }, "Last 7 days"),
      h(
        "span",
        { class: "tag tag--outline" },
        `${nf(Math.round(data.week.reduce((a, d) => a + d.calories, 0) / 7))} avg kcal`
      )
    ),
    barChart(
      data.week.map((d) => ({ label: d.date.slice(8), value: d.calories })),
      { color: "yellow", height: 140 }
    )
  );

  const activeCard = data.active_session
    ? h(
        "section",
        { class: "card card--blue" },
        h("span", { class: "tag" }, "In progress"),
        h("h2", { style: { "margin-top": "0.5rem" } }, data.active_session.name),
        h("p", { class: "muted small" }, `${relDay(data.active_session.date)} · not finished`),
        h(
          "a",
          { class: "button button--white", href: "#/workouts" },
          "Continue workout →"
        )
      )
    : null;

  const recent = data.recent.length
    ? h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head" },
          h("h2", { class: "card-title" }, "Recent workouts"),
          h("a", { class: "link-btn small", href: "#/workouts" }, "View all")
        ),
        h(
          "div",
          { class: "list" },
          data.recent.map((s) =>
            h(
              "div",
              { class: "list-item" },
              h(
                "div",
                { class: "grow" },
                h("strong", {}, s.name),
                h("span", { class: "muted small mono" }, relDay(s.date))
              ),
              h("span", { class: "tag tag--outline" }, `${nf(s.volume)} kg`)
            )
          )
        )
      )
    : h(
        "section",
        { class: "card" },
        h("h2", { class: "card-title" }, "Recent workouts"),
        h(
          "p",
          { class: "muted", style: { "margin-top": "0.5rem" } },
          "No workouts logged yet. Pick a routine or start an empty session."
        ),
        h("a", { class: "button button--sm", href: "#/workouts" }, "Go to workouts")
      );

  const statsRow = h(
    "div",
    { class: "stat-row" },
    statBlock("BMI", user.targets?.bmi ? nf(user.targets.bmi, 1) : "—", "calculated"),
    statBlock("BMR", user.targets?.bmr ? nf(user.targets.bmr) : "—", "kcal at rest"),
    statBlock("TDEE", user.targets?.tdee ? nf(user.targets.tdee) : "—", "kcal maintenance"),
    statBlock("Goal", user.targets?.goal_label || "—", `target ${nf(target.calories)} kcal`)
  );

  root.append(
    ...[hero, h("div", { class: "grid grid-2" }, weightCard, weekCard), activeCard, statsRow,
      h(
        "div",
        { class: "grid grid-2" },
        recent,
        h(
          "section",
          { class: "card card--green" },
          h("h2", { class: "card-title" }, "This week"),
          h(
            "p",
            { style: { "margin-top": "0.5rem" } },
            `${data.week.filter((d) => d.calories > 0).length} of the last 7 days logged.`
          ),
          h(
            "a",
            { class: "button button--white button--sm", href: "#/progress" },
            "See full progress"
          )
        )
      )].filter(Boolean)
  );
}
