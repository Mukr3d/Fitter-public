import * as api from "../api.js";
import {
  barChart,
  clear,
  confirmDialog,
  field,
  h,
  nf,
  openModal,
  progressBar,
  select,
  toast,
  todayISO,
} from "../ui.js";
import { openFoodForm, openFoodSearch } from "./common.js";

const UNIT_OPTIONS = [
  { value: "g", label: "grams" },
  { value: "serving", label: "serving" },
];

function entryAmount(entry) {
  if (entry.unit === "g") return `${nf(entry.quantity)} g · ${nf(entry.calories)} kcal`;
  return `${nf(entry.quantity, 1)} serving(s) (${nf(entry.grams)} g) · ${nf(entry.calories)} kcal`;
}

function unitOptions(food) {
  const options = [{ value: "g", label: "grams" }];
  options.push({
    value: "serving",
    label: food?.measure === "piece" ? "pieces" : "serving",
  });
  return options;
}

export async function renderNutrition(root, ctx) {
  const state = { day: todayISO() };
  // Last loaded day payload. The forms below need its meal list, and they are
  // built later, so the data must live outside draw().
  let view = null;

  async function load() {
    const [day, meals, week] = await Promise.all([
      api.get(`/nutrition/day?day=${state.day}`),
      api.get("/meals"),
      api.get("/nutrition/week"),
    ]);
    view = day;
    draw(day, meals, week);
  }

  const currentMeals = () => view?.meals ?? [];

  function changeDay(delta) {
    const d = new Date(`${state.day}T00:00:00`);
    d.setDate(d.getDate() + delta);
    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    state.day = iso;
    load();
  }

  function addEntry(food, presetMeal) {
    const byPiece = food.measure === "piece";
    const quantity = h("input", {
      class: "input",
      type: "number",
      step: "0.1",
      min: "0.1",
      value: byPiece ? "1" : "100",
      required: true,
      inputmode: "decimal",
    });
    const unit = select(unitOptions(food), byPiece ? "serving" : "g", { class: "select" });
    const meals = currentMeals();
    const meal = select(
      meals.map((m) => ({ value: m.id, label: m.name })),
      presetMeal?.id ?? meals[0]?.id,
      { class: "select" }
    );
    const preview = h("p", { class: "mono small" }, "");

    function updatePreview() {
      const q = Number(quantity.value) || 0;
      const grams = unit.value === "g" ? q : q * food.serving_grams;
      const factor = grams / 100;
      preview.textContent = `${nf(food.calories * factor)} kcal · P ${nf(food.protein * factor, 1)} g · C ${nf(
        food.carbs * factor,
        1
      )} g · F ${nf(food.fat * factor, 1)} g`;
    }
    quantity.addEventListener("input", updatePreview);
    unit.addEventListener("change", updatePreview);
    updatePreview();

    const save = h("button", { class: "button", type: "submit" }, "Add to diary");
    const cancel = h("button", { class: "button button--ghost", type: "button" }, "Cancel");
    const form = h(
      "form",
      { class: "stack", novalidate: true },
      h(
        "div",
        { class: "card card--yellow", style: { "box-shadow": "4px 4px 0 #000" } },
        h("strong", {}, food.name),
        h(
          "div",
          { class: "mono small" },
          `${nf(food.calories)} kcal / 100 g · serving ${food.serving_label} (${nf(food.serving_grams)} g)`
        )
      ),
      h("div", { class: "field-row" }, field("Quantity", quantity), field("Unit", unit)),
      field("Meal", meal),
      preview,
      h("div", { class: "modal-foot", style: { padding: "0.5rem 0 0", border: "none" } }, cancel, save)
    );

    const modal = openModal({ title: "Log food", body: form });
    cancel.addEventListener("click", () => modal.close());

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!Number(quantity.value) || Number(quantity.value) <= 0) {
        toast("Enter a quantity greater than zero", "error");
        return;
      }
      save.disabled = true;
      try {
        await api.post("/nutrition/entries", {
          meal_id: Number(meal.value),
          food_id: food.id,
          date: state.day,
          quantity: Number(quantity.value),
          unit: unit.value,
        });
        modal.close();
        toast(`${food.name} added`, "success");
        load();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        save.disabled = false;
      }
    });
    quantity.focus();
    quantity.select();
  }

  function editEntry(entry, meal) {
    const quantity = h("input", {
      class: "input",
      type: "number",
      step: "0.1",
      min: "0.1",
      value: entry.quantity,
      required: true,
      inputmode: "decimal",
    });
    const unit = select(UNIT_OPTIONS, entry.unit);
    const mealSel = select(
      currentMeals().map((m) => ({ value: m.id, label: m.name })),
      meal.id
    );
    const save = h("button", { class: "button", type: "submit" }, "Save changes");
    const cancel = h("button", { class: "button button--ghost", type: "button" }, "Cancel");
    const form = h(
      "form",
      { class: "stack", novalidate: true },
      h("h3", {}, entry.name),
      h("div", { class: "field-row" }, field("Quantity", quantity), field("Unit", unit)),
      field("Meal", mealSel),
      h("div", { class: "modal-foot", style: { padding: "0.5rem 0 0", border: "none" } }, cancel, save)
    );
    const modal = openModal({ title: "Edit entry", body: form });
    cancel.addEventListener("click", () => modal.close());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        await api.patch(
          `/nutrition/entries/${entry.id}`,
          {
            quantity: Number(quantity.value),
            unit: unit.value,
            meal_id: Number(mealSel.value),
          },
          { ifVersion: entry.version }
        );
        modal.close();
        toast("Entry updated", "success");
        load();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        save.disabled = false;
      }
    });
  }

  function customFoodModal() {
    openFoodForm({ onSaved: (food) => addEntry(food) });
  }

  function addMealModal() {
    const name = h("input", { class: "input", required: true, placeholder: "e.g. Pre-workout" });
    const save = h("button", { class: "button", type: "submit" }, "Add meal");
    const cancel = h("button", { class: "button button--ghost", type: "button" }, "Cancel");
    const form = h(
      "form",
      { class: "stack", novalidate: true },
      field("Meal name", name),
      h("div", { class: "modal-foot", style: { padding: "0.5rem 0 0", border: "none" } }, cancel, save)
    );
    const modal = openModal({ title: "New meal category", body: form });
    cancel.addEventListener("click", () => modal.close());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        await api.post("/meals", { name: name.value.trim() });
        modal.close();
        load();
      } catch (err) {
        toast(err.message, "error");
      }
    });
    name.focus();
  }

  function draw(dayData, meals, week) {
    // load() can run again after a change, so the old screen must go first.
    clear(root);
    const t = dayData.targets;
    const totals = dayData.totals;

    const header = h(
      "div",
      { class: "page-head" },
      h(
        "div",
        {},
        h("span", { class: "eyebrow" }, "Food diary"),
        h("h1", {}, "Nutrition"),
        h("p", { class: "muted", style: { "margin-bottom": "0" } }, `${dayData.date}`)
      ),
      h(
        "div",
        { class: "row" },
        h("button", { class: "icon-btn", type: "button", "aria-label": "Previous day", onclick: () => changeDay(-1) }, "←"),
        h("input", {
          class: "input",
          type: "date",
          value: state.day,
          max: todayISO(),
          "aria-label": "Diary date",
          onchange: (e) => {
            state.day = e.target.value;
            load();
          },
          style: { width: "auto" },
        }),
        h("button", { class: "icon-btn", type: "button", "aria-label": "Next day", onclick: () => changeDay(1) }, "→")
      )
    );

    const summary = h(
      "section",
      { class: "card card--yellow" },
      h(
        "div",
        { class: "row row--between" },
        h("h2", { class: "card-title" }, "Daily overview"),
        h(
          "button",
          { class: "button button--sm button--white", type: "button", onclick: () => openFoodSearch({ onPick: addEntry }) },
          "＋ Add food"
        )
      ),
      h(
        "div",
        { class: "grid grid-2", style: { "align-items": "end" } },
        h(
          "div",
          {},
          h("div", { class: "eyebrow" }, "Consumed"),
          h(
            "div",
            { class: "row", style: { "align-items": "baseline" } },
            h("span", { class: "big-number" }, nf(totals.calories)),
            h("span", { class: "mono" }, `/ ${nf(t.calories)} kcal`)
          ),
          h(
            "p",
            { class: "mono small" },
            `${dayData.remaining.calories >= 0 ? nf(dayData.remaining.calories) : `+${nf(Math.abs(dayData.remaining.calories))}`} kcal ${
              dayData.remaining.calories >= 0 ? "remaining" : "over target"
            }`
          )
        ),
        h(
          "div",
          { class: "stack" },
          progressBar("Protein", totals.protein, t.protein, "green"),
          progressBar("Carbs", totals.carbs, t.carbs, "blue"),
          progressBar("Fat", totals.fat, t.fat, "orange")
        )
      )
    );

    const mealSections = dayData.meals.map((meal) =>
      h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head" },
          h("h2", { class: "card-title" }, meal.name),
          h(
            "div",
            { class: "row" },
            h("span", { class: "tag tag--outline" }, `${nf(meal.totals.calories)} kcal`),
            h(
              "button",
              {
                class: "button button--sm button--ghost",
                type: "button",
                "aria-label": `Add food to ${meal.name}`,
                onclick: () =>
                  openFoodSearch({
                    title: `Add to ${meal.name}`,
                    onPick: (food) => addEntry(food, meal),
                  }),
              },
              "＋ Add"
            )
          )
        ),
        meal.entries.length
          ? h(
              "div",
              { class: "list" },
              meal.entries.map((entry) =>
                h(
                  "div",
                  { class: "list-item" },
                  h(
                    "div",
                    { class: "grow" },
                    h("strong", {}, entry.name),
                    h(
                      "span",
                      { class: "muted small mono" },
                      entryAmount(entry)
                    ),
                    h(
                      "div",
                      { class: "pill-row", style: { "margin-top": "0.25rem" } },
                      h("span", { class: "tag tag--green" }, `P ${nf(entry.protein, 1)}`),
                      h("span", { class: "tag tag--blue" }, `C ${nf(entry.carbs, 1)}`),
                      h("span", { class: "tag tag--orange" }, `F ${nf(entry.fat, 1)}`)
                    )
                  ),
                  h(
                    "div",
                    { class: "row", style: { gap: "0.35rem" } },
                    h(
                      "button",
                      {
                        class: "icon-btn",
                        type: "button",
                        "aria-label": `Edit ${entry.name}`,
                        onclick: () => editEntry(entry, meal),
                      },
                      "✎"
                    ),
                    h(
                      "button",
                      {
                        class: "icon-btn",
                        type: "button",
                        "aria-label": `Delete ${entry.name}`,
                        onclick: async () => {
                          if (!(await confirmDialog(`Delete ${entry.name} from ${meal.name}?`))) return;
                          await api.del(`/nutrition/entries/${entry.id}`, { ifVersion: entry.version });
                          toast("Entry deleted", "success");
                          load();
                        },
                      },
                      "✕"
                    )
                  )
                )
              )
            )
          : h("p", { class: "muted small", style: { "margin-bottom": "0" } }, "Nothing logged for this meal yet.")
      )
    );

    const sidebar = h(
      "div",
      { class: "stack" },
      h(
        "section",
        { class: "card" },
        h("h2", { class: "card-title" }, "Last 7 days"),
        barChart(
          week.days.map((d) => ({ label: d.date.slice(8), value: d.calories })),
          { color: "blue", height: 130 }
        ),
        h("p", { class: "mono small" }, `Average ${nf(week.average_calories)} kcal · target ${nf(week.target)}`)
      ),
      h(
        "section",
        { class: "card" },
        h("h2", { class: "card-title" }, "Food tools"),
        h(
          "div",
          { class: "stack", style: { "margin-top": "0.6rem" } },
          ctx.user?.is_owner
            ? h(
                "button",
                { class: "button button--block button--yellow", type: "button", onclick: customFoodModal },
                "＋ New food"
              )
            : null,
          h(
            "button",
            { class: "button button--block button--ghost", type: "button", onclick: () => ctx.navigate("foods") },
            "Browse food library"
          ),
          h("button", { class: "button button--block button--ghost", type: "button", onclick: addMealModal }, "＋ New meal category"),
          h(
            "button",
            {
              class: "button button--block button--ghost",
              type: "button",
              onclick: async () => {
                const meal = dayData.meals[dayData.meals.length - 1];
                if (!meal) return;
                if (!(await confirmDialog(`Delete the "${meal.name}" meal and its entries?`, { confirmLabel: "Delete meal" }))) return;
                try {
                  await api.del(`/meals/${meal.id}`);
                  toast("Meal removed", "success");
                  load();
                } catch (err) {
                  toast(err.message, "error");
                }
              },
            },
            "Remove last meal"
          )
        )
      )
    );

    root.append(
      header,
      summary,
      h(
        "div",
        { class: "grid grid-2", style: { "align-items": "start" } },
        h("div", { class: "stack" }, mealSections),
        sidebar
      )
    );
  }

  await load();
}
