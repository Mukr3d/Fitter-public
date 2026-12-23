import * as api from "../api.js";
import { confirmDialog, h, nf, select, toast } from "../ui.js";
import { openFoodForm } from "./common.js";

const MACROS = [
  { key: "protein", label: "P", color: "green" },
  { key: "carbs", label: "C", color: "blue" },
  { key: "fat", label: "F", color: "orange" },
];

const isPiece = (food) => (food?.measure || "weight") === "piece";

function servingText(food) {
  if (isPiece(food)) return `${food.serving_label} · ${nf(food.serving_grams)} g`;
  return food.serving_label;
}

function macroCalculator(foods) {
  const pick = select(
    foods.map((food) => ({
      value: food.id,
      label: `${food.name} · ${nf(food.calories)} kcal / 100 g`,
    })),
    foods[0]?.id,
    { "aria-label": "Food to calculate" }
  );
  const amount = h("input", {
    class: "input",
    type: "number",
    min: "0.1",
    step: "0.1",
    value: "100",
    inputmode: "decimal",
    "aria-label": "Amount",
  });
  const unit = h("select", { class: "select", "aria-label": "Amount unit" });
  const result = h("div", { class: "stack", style: { gap: "0.35rem" } });

  const current = () => foods.find((food) => String(food.id) === pick.value);

  function fillUnits(reset) {
    const food = current();
    if (!food) return;
    const options = [{ value: "g", label: "grams" }];
    if (food.serving_grams) {
      options.push({
        value: "serving",
        label: isPiece(food) ? `pieces (${nf(food.serving_grams)} g each)` : food.serving_label,
      });
    }
    unit.replaceChildren(
      ...options.map((option) => h("option", { value: option.value }, option.label))
    );
    if (reset) {
      unit.value = isPiece(food) ? "serving" : "g";
      amount.value = isPiece(food) ? "1" : "100";
    }
    update();
  }

  function update() {
    const food = current();
    if (!food) {
      result.replaceChildren(h("p", { class: "muted small" }, "No foods to calculate yet."));
      return;
    }
    const q = Number(amount.value) || 0;
    const grams = unit.value === "serving" ? q * food.serving_grams : q;
    const factor = grams / 100;
    result.replaceChildren(
      h(
        "div",
        { class: "row", style: { "align-items": "baseline", gap: "0.4rem" } },
        h("span", { class: "big-number" }, nf(food.calories * factor)),
        h("span", { class: "mono" }, "kcal"),
        h("span", { class: "muted small mono" }, `· ${nf(grams)} g`),
        h("span", { class: "muted small mono" }, `· ${nf(q, unit.value === "g" ? 0 : 1)} ${unit.value === "g" ? "g" : isPiece(food) ? "piece(s)" : "serving(s)"}`)
      ),
      h(
        "div",
        { class: "pill-row" },
        MACROS.map((macro) =>
          h(
            "span",
            { class: `tag tag--${macro.color}` },
            `${macro.label} ${nf(food[macro.key] * factor, 1)} g`
          )
        )
      )
    );
  }

  pick.addEventListener("change", () => fillUnits(true));
  amount.addEventListener("input", update);
  unit.addEventListener("change", update);

  const card = h(
    "section",
    { class: "card card--yellow stack" },
    h(
      "div",
      {},
      h("h2", { class: "card-title" }, "Macro calculator"),
      h(
        "p",
        { class: "muted small", style: { "margin-bottom": "0" } },
        "Pick a food, enter grams or pieces, and see the totals."
      )
    ),
    h("div", { class: "field-row" }, h("div", { class: "field" }, h("label", {}, "Food"), pick)),
    h(
      "div",
      { class: "field-row" },
      h("div", { class: "field" }, h("label", {}, "Amount"), amount),
      h("div", { class: "field" }, h("label", {}, "Unit"), unit)
    ),
    result
  );

  fillUnits(true);
  return card;
}

export async function renderFoods(root, ctx) {
  const state = { q: "", category: "all", customOnly: false };
  const isAdmin = Boolean(ctx.user?.is_owner);
  let foods = [];
  const calculatorHost = h("div", {});

  function drawCalculator() {
    calculatorHost.replaceChildren();
    if (foods.length) calculatorHost.appendChild(macroCalculator(foods));
  }

  const search = h("input", {
    class: "input",
    type: "search",
    placeholder: "Search by name…",
    "aria-label": "Search the food library",
    autocomplete: "off",
  });
  const chips = h("div", { class: "row", role: "group", "aria-label": "Filter by category" });
  const summary = h("p", { class: "muted small", style: { "margin-bottom": "0" } }, "");
  const body = h("div", {});

  function visibleFoods() {
    return foods.filter(
      (food) =>
        (state.category === "all" || food.category === state.category) &&
        (!state.customOnly || food.custom)
    );
  }

  function drawChips() {
    const categories = Array.from(new Set(foods.map((f) => f.category))).sort();
    const options = [
      { value: "all", label: "All" },
      ...categories.map((c) => ({ value: c, label: c })),
      { value: "custom", label: "Custom" },
    ];
    chips.replaceChildren(
      ...options.map((option) =>
        h(
          "button",
          {
            class: "chip",
            type: "button",
            "aria-pressed": String(
              option.value === "custom"
                ? state.customOnly
                : option.value === state.category && !state.customOnly
            ),
            onclick: () => {
              if (option.value === "custom") {
                state.customOnly = !state.customOnly;
              } else {
                state.category = option.value;
                state.customOnly = false;
              }
              drawChips();
              drawTable();
            },
          },
          option.label
        )
      )
    );
  }

  function macroCell(value) {
    return h("td", { class: "mono" }, nf(value, 1));
  }

  function editFood(food) {
    openFoodForm({ food, onSaved: () => reload() });
  }

  async function removeFood(food) {
    if (!(await confirmDialog(`Delete “${food.name}” from the food library?`, { confirmLabel: "Delete food" })))
      return;
    try {
      await api.del(`/foods/${food.id}`);
      toast("Food deleted", "success");
      reload();
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function actionCell(food) {
    return h(
      "td",
      {},
      h(
        "div",
        { class: "row", style: { gap: "0.35rem" } },
        h(
          "button",
          {
            class: "icon-btn",
            type: "button",
            "aria-label": `Edit ${food.name}`,
            onclick: () => editFood(food),
          },
          "✎"
        ),
        h(
          "button",
          {
            class: "icon-btn",
            type: "button",
            "aria-label": `Delete ${food.name}`,
            onclick: () => removeFood(food),
          },
          "✕"
        )
      )
    );
  }

  function drawTable() {
    const visible = visibleFoods();
    summary.textContent = `${visible.length} of ${foods.length} foods · macros per 100 g`;
    if (!visible.length) {
      body.replaceChildren(
        h(
          "div",
          { class: "card" },
          h("h2", { class: "card-title" }, "Nothing here yet"),
          h(
            "p",
            { class: "muted" },
            foods.length
              ? "No foods match this search or filter."
              : "The library is empty — add the first food."
          ),
          isAdmin
            ? h(
                "button",
                {
                  class: "button button--yellow",
                  type: "button",
                  onclick: () => openFoodForm({ onSaved: () => reload() }),
                },
                "＋ New food"
              )
            : null
        )
      );
      return;
    }

    body.replaceChildren(
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          {},
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              h("th", { scope: "col" }, "Food"),
              h("th", { scope: "col" }, "Category"),
              h("th", { scope: "col" }, "kcal"),
              MACROS.map((m) => h("th", { scope: "col" }, m.label)),
              h("th", { scope: "col" }, "Serving"),
              isAdmin ? h("th", { scope: "col" }, "Actions") : null
            )
          ),
          h(
            "tbody",
            {},
            visible.map((food) =>
              h(
                "tr",
                {},
                h(
                  "td",
                  {},
                  h("strong", {}, food.name),
                  food.custom
                    ? h(
                        "span",
                        {
                          class: "tag tag--yellow",
                          style: { "margin-left": "0.4rem", "font-size": "0.65rem" },
                        },
                        "custom"
                      )
                    : null,
                  isPiece(food)
                    ? h(
                        "span",
                        {
                          class: "tag tag--blue",
                          style: { "margin-left": "0.4rem", "font-size": "0.65rem" },
                        },
                        "pieces"
                      )
                    : null
                ),
                h("td", { class: "muted small" }, food.category),
                h("td", { class: "mono" }, nf(food.calories)),
                MACROS.map((m) => macroCell(food[m.key])),
                h("td", { class: "muted small" }, servingText(food)),
                isAdmin ? actionCell(food) : null
              )
            )
          )
        )
      )
    );
  }

  async function load() {
    try {
      foods = await api.get(`/foods?q=${encodeURIComponent(state.q)}&limit=500`);
      drawChips();
      drawTable();
    } catch (err) {
      body.replaceChildren(h("p", { class: "tag tag--red" }, err.message));
    }
  }

  async function reload() {
    state.q = "";
    state.category = "all";
    state.customOnly = false;
    search.value = "";
    await load();
    drawCalculator();
  }

  let debounce;
  search.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      state.q = search.value.trim();
      load();
    }, 250);
  });

  root.append(
    h(
      "div",
      { class: "page-head" },
      h(
        "div",
        {},
        h("span", { class: "eyebrow" }, "Food database"),
        h("h1", {}, "Food library"),
        h(
          "p",
          { class: "muted", style: { "margin-bottom": "0" } },
          isAdmin
            ? "Every user can browse these foods. Only the admin can add, edit or remove them."
            : "Browse foods and their macros. The admin maintains this library."
        )
      ),
      isAdmin
        ? h(
            "button",
            {
              class: "button button--yellow",
              type: "button",
              onclick: () => openFoodForm({ onSaved: () => reload() }),
            },
            "＋ New food"
          )
        : null
    ),
    calculatorHost,
    h("div", { class: "card" }, h("div", { class: "stack" }, search, chips, summary, body))
  );

  await load();
  drawCalculator();
}
