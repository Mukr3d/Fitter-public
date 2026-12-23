import * as api from "../api.js";
import { clear, fmtDateLong, h, monthKey, nf, relDay } from "../ui.js";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export async function renderCalendar(root, ctx) {
  let month = monthKey();
  let selected = null;
  let data = null;

  const gridWrap = h("div", {});
  const detail = h("section", { class: "card" });

  function shiftMonth(delta) {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    selected = null;
    load();
  }

  function dayInfo(iso) {
    return data.days.find((d) => d.date === iso);
  }

  async function load() {
    gridWrap.replaceChildren(h("p", { class: "muted" }, "Loading calendar…"));
    try {
      data = await api.get(`/calendar?month=${month}`);
      drawGrid();
      drawDetail();
    } catch (err) {
      gridWrap.replaceChildren(h("p", { class: "tag tag--red" }, err.message));
    }
  }

  function drawGrid() {
    const [year, mon] = month.split("-").map(Number);
    const total = new Date(year, mon, 0).getDate();

    const cells = [];
    for (let i = 0; i < data.first_weekday; i += 1) {
      cells.push(h("div", { style: { "min-height": "58px" } }));
    }
    for (let dayNum = 1; dayNum <= total; dayNum += 1) {
      const iso = `${month}-${String(dayNum).padStart(2, "0")}`;
      const info = dayInfo(iso);
      const isSelected = selected === iso;
      cells.push(
        h(
          "button",
          {
            type: "button",
            "aria-label": `${fmtDateLong(iso)}${info ? `, ${info.workouts.length} workouts, ${nf(info.calories)} kcal logged` : ", no activity"}`,
            "aria-pressed": isSelected ? "true" : "false",
            onclick: () => {
              selected = isSelected ? null : iso;
              drawGrid();
              drawDetail();
            },
            style: {
              "min-height": "58px",
              border: "3px solid #000",
              background: isSelected ? "#FFEB3B" : "#FFF",
              display: "grid",
              "align-content": "start",
              gap: "4px",
              padding: "0.35rem",
              "text-align": "left",
              cursor: "pointer",
              "box-shadow": isSelected ? "3px 3px 0 #000" : "none",
            },
          },
          h("span", { class: "mono small", style: { "font-weight": "700" } }, String(dayNum)),
          h(
            "span",
            { class: "row", style: { gap: "3px" } },
            info?.workouts.length ? h("span", { class: "tag tag--blue", style: { padding: "1px 3px", "font-size": "0.55rem" } }, "W") : null,
            info?.calories ? h("span", { class: "tag tag--yellow", style: { padding: "1px 3px", "font-size": "0.55rem" } }, "N") : null,
            info?.weight ? h("span", { class: "tag tag--green", style: { padding: "1px 3px", "font-size": "0.55rem" } }, "⚖") : null
          )
        )
      );
    }

    clear(gridWrap);
    gridWrap.appendChild(
      h(
        "div",
        { class: "card" },
        h(
          "div",
          { class: "card-head" },
          h("h2", { class: "card-title" }, new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" })),
          h(
            "div",
            { class: "row" },
            h("button", { class: "icon-btn", type: "button", "aria-label": "Previous month", onclick: () => shiftMonth(-1) }, "←"),
            h("button", { class: "icon-btn", type: "button", "aria-label": "Next month", onclick: () => shiftMonth(1) }, "→")
          )
        ),
        h(
          "div",
          { style: { display: "grid", "grid-template-columns": "repeat(7, minmax(0, 1fr))", gap: "4px", "margin-bottom": "4px" } },
          WEEKDAYS.map((d) => h("span", { class: "mono small", style: { "text-align": "center" }, "aria-hidden": "true" }, d.slice(0, 1)))
        ),
        h(
          "div",
          { style: { display: "grid", "grid-template-columns": "repeat(7, minmax(0, 1fr))", gap: "4px" } },
          cells
        ),
        h(
          "div",
          { class: "row", style: { "margin-top": "0.75rem", gap: "0.4rem" } },
          h("span", { class: "tag tag--blue" }, "W workout"),
          h("span", { class: "tag tag--yellow" }, "N nutrition"),
          h("span", { class: "tag tag--green" }, "⚖ weight")
        )
      )
    );
  }

  function drawDetail() {
    clear(detail);
    if (!selected) {
      detail.append(
        h("h2", { class: "card-title" }, "Day details"),
        h("p", { class: "muted", style: { "margin-top": "0.4rem" } }, "Select a date to see that day's training and nutrition.")
      );
      return;
    }
    const info = dayInfo(selected);
    detail.append(
      h("div", { class: "card-head" }, h("h2", { class: "card-title" }, relDay(selected))),
      info
        ? h(
            "div",
            { class: "stack" },
            h(
              "div",
              { class: "stat-row" },
              h("div", { class: "stat" }, h("div", { class: "stat-label" }, "Calories"), h("div", { class: "stat-value" }, nf(info.calories))),
              h(
                "div",
                { class: "stat" },
                h("div", { class: "stat-label" }, "Weight"),
                h("div", { class: "stat-value" }, info.weight ? `${nf(info.weight, 1)} kg` : "—")
              ),
              h(
                "div",
                { class: "stat" },
                h("div", { class: "stat-label" }, "Workouts"),
                h("div", { class: "stat-value" }, String(info.workouts.length))
              )
            ),
            info.workouts.length
              ? h(
                  "div",
                  { class: "list" },
                  info.workouts.map((w) =>
                    h(
                      "div",
                      { class: "list-item" },
                      h("span", { class: "grow" }, h("strong", {}, w.name)),
                      h("a", { class: "button button--sm button--ghost", href: "#/workouts" }, "Open")
                    )
                  )
                )
              : h("p", { class: "muted" }, "Rest day — no workout recorded.")
          )
        : h("p", { class: "muted" }, "Nothing logged for this day."),
      h(
        "div",
        { class: "row", style: { "margin-top": "0.75rem" } },
        h("a", { class: "button button--sm button--yellow", href: "#/nutrition" }, "Food diary"),
        h("a", { class: "button button--sm button--ghost", href: "#/workouts" }, "Workouts")
      )
    );
  }

  root.append(
    h(
      "div",
      { class: "page-head" },
      h(
        "div",
        {},
        h("span", { class: "eyebrow" }, "History"),
        h("h1", {}, "Calendar"),
        h("p", { class: "muted", style: { "margin-bottom": "0" } }, "Every workout, meal and weigh-in by date.")
      )
    ),
    gridWrap,
    detail
  );

  await load();
}
