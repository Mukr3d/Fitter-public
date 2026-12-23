import * as api from "../api.js";
import { field, h, openModal, select, toast, todayISO } from "../ui.js";

export function openWeightModal(ctx) {
  const dateInput = h("input", {
    class: "input",
    type: "date",
    value: todayISO(),
    max: todayISO(),
    required: true,
  });
  const weightInput = h("input", {
    class: "input",
    type: "number",
    step: "0.1",
    min: "1",
    max: "499",
    placeholder: "e.g. 78.4",
    required: true,
    inputmode: "decimal",
  });
  const fatInput = h("input", {
    class: "input",
    type: "number",
    step: "0.1",
    min: "0",
    max: "80",
    placeholder: "optional",
    inputmode: "decimal",
  });
  const noteInput = h("input", { class: "input", type: "text", maxlength: "200", placeholder: "optional" });

  const save = h("button", { class: "button", type: "submit" }, "Save weight");
  const cancel = h("button", { class: "button button--ghost", type: "button" }, "Cancel");

  const form = h(
    "form",
    { class: "stack", novalidate: true },
    field("Date", dateInput),
    field("Weight (kg)", weightInput),
    field("Body fat % (optional)", fatInput),
    field("Note (optional)", noteInput),
    h("div", { class: "modal-foot", style: { padding: "0.5rem 0 0", border: "none" } }, cancel, save)
  );

  const modal = openModal({
    title: "Log body weight",
    body: form,
  });

  cancel.addEventListener("click", () => modal.close());

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const weight = Number(weightInput.value);
    if (!dateInput.value || !weight || weight <= 0) {
      toast("Enter a valid date and weight", "error");
      return;
    }
    save.disabled = true;
    try {
      await api.post("/weights", {
        date: dateInput.value,
        weight_kg: weight,
        body_fat: fatInput.value ? Number(fatInput.value) : null,
        note: noteInput.value.trim() || null,
      });
      const me = await api.get("/auth/me");
      ctx.setUser(me);
      modal.close();
      toast("Weight saved", "success");
      ctx.reload();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      save.disabled = false;
    }
  });

  weightInput.focus();
  return modal;
}

export function mealOptions(meals) {
  return meals.map((m) => ({ value: m.id, label: m.name }));
}

export function openFoodForm({ onSaved, title, food = null } = {}) {
  const editing = Boolean(food);
  const isPiece = (food?.measure || "weight") === "piece";
  const round1 = (value) => Math.round(Number(value) * 10) / 10;

  const measure = select(
    [
      { value: "weight", label: "By weight (per 100 g)" },
      { value: "piece", label: "By pieces / count" },
    ],
    food?.measure || "weight",
    { "aria-label": "Measured by" }
  );
  const name = h("input", {
    class: "input",
    required: true,
    maxlength: "120",
    placeholder: "e.g. Auntie's oat bake",
    value: food?.name || "",
  });
  const category = h("input", {
    class: "input",
    value: food?.category || "Custom",
    maxlength: "40",
  });

  const gramsPerPiece = () => Math.max(Number(servingGrams.value) || 100, 1);
  const enteredFromPer100 = (per100) =>
    measure.value === "piece" ? round1(Number(per100) * gramsPerPiece() / 100) : Number(per100);

  const calories = h("input", { class: "input", type: "number", min: "0", step: "1", required: true });
  const protein = h("input", { class: "input", type: "number", min: "0", step: "0.1", value: "0" });
  const carbs = h("input", { class: "input", type: "number", min: "0", step: "0.1", value: "0" });
  const fat = h("input", { class: "input", type: "number", min: "0", step: "0.1", value: "0" });
  const servingLabel = h("input", {
    class: "input",
    maxlength: "60",
    value: food?.serving_label || (isPiece ? "1 piece" : "100 g"),
  });
  const servingGrams = h("input", {
    class: "input",
    type: "number",
    min: "1",
    step: "1",
    value: String(food?.serving_grams ?? 100),
    inputmode: "decimal",
  });

  if (food) {
    calories.value = String(enteredFromPer100(food.calories));
    protein.value = String(enteredFromPer100(food.protein));
    carbs.value = String(enteredFromPer100(food.carbs));
    fat.value = String(enteredFromPer100(food.fat));
  } else {
    calories.placeholder = "0";
  }

  function labelled(labelEl, input) {
    return h("div", { class: "field" }, labelEl, input);
  }

  const kcalLabel = h("label", {}, "Calories / 100 g");
  const proteinLabel = h("label", {}, "Protein g / 100 g");
  const carbsLabel = h("label", {}, "Carbs g / 100 g");
  const fatLabel = h("label", {}, "Fat g / 100 g");
  const servingLabelLabel = h("label", {}, "Serving label");
  const servingGramsLabel = h("label", {}, "Serving weight (g)");
  const hint = h("p", { class: "muted small" }, "");

  function syncLabels() {
    const byPiece = measure.value === "piece";
    kcalLabel.textContent = byPiece ? "Calories / piece" : "Calories / 100 g";
    proteinLabel.textContent = byPiece ? "Protein g / piece" : "Protein g / 100 g";
    carbsLabel.textContent = byPiece ? "Carbs g / piece" : "Carbs g / 100 g";
    fatLabel.textContent = byPiece ? "Fat g / piece" : "Fat g / 100 g";
    servingLabelLabel.textContent = byPiece ? "Piece label" : "Serving label";
    servingGramsLabel.textContent = byPiece ? "Weight per piece (g)" : "Serving weight (g)";
    servingLabel.placeholder = byPiece ? "1 egg" : "100 g";
    hint.textContent = byPiece
      ? "Enter the macros for one piece and how much that piece weighs. Log it by count in the diary."
      : "Macros per 100 g. Only the admin can edit the shared food library.";
  }

  measure.addEventListener("change", () => {
    const ratio = gramsPerPiece() / 100;
    const toPiece = measure.value === "piece";
    for (const input of [calories, protein, carbs, fat]) {
      const value = Number(input.value);
      if (!Number.isFinite(value) || value === 0) continue;
      input.value = String(round1(toPiece ? value * ratio : value / ratio));
    }
    syncLabels();
  });

  syncLabels();

  const save = h("button", { class: "button", type: "submit" }, editing ? "Save changes" : "Save food");
  const cancel = h("button", { class: "button button--ghost", type: "button" }, "Cancel");
  const form = h(
    "form",
    { class: "stack", novalidate: true },
    labelled(h("label", {}, "Food name"), name),
    h("div", { class: "field-row" }, labelled(h("label", {}, "Category"), category), labelled(h("label", {}, "Measured by"), measure)),
    h("div", { class: "field-row" }, labelled(kcalLabel, calories), labelled(proteinLabel, protein)),
    h("div", { class: "field-row" }, labelled(carbsLabel, carbs), labelled(fatLabel, fat)),
    h("div", { class: "field-row" }, labelled(servingLabelLabel, servingLabel), labelled(servingGramsLabel, servingGrams)),
    hint,
    h("div", { class: "modal-foot", style: { padding: "0.5rem 0 0", border: "none" } }, cancel, save)
  );
  const modal = openModal({ title: title || (editing ? "Edit food" : "New food"), body: form });
  cancel.addEventListener("click", () => modal.close());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const grams = Number(servingGrams.value) || 100;
    if (!name.value.trim() || !(Number(calories.value) > 0)) {
      toast("Enter a food name and its calories", "error");
      return;
    }
    const factor = measure.value === "piece" ? 100 / Math.max(grams, 1) : 1;
    const payload = {
      name: name.value.trim(),
      category: category.value.trim() || "Custom",
      calories: round1(Number(calories.value) * factor),
      protein: round1((Number(protein.value) || 0) * factor),
      carbs: round1((Number(carbs.value) || 0) * factor),
      fat: round1((Number(fat.value) || 0) * factor),
      serving_label:
        servingLabel.value.trim() || (measure.value === "piece" ? "1 piece" : "100 g"),
      serving_grams: grams,
      is_liquid: food?.is_liquid ?? false,
      measure: measure.value,
    };
    save.disabled = true;
    try {
      const saved = editing
        ? await api.put(`/foods/${food.id}`, payload)
        : await api.post("/foods", payload);
      modal.close();
      if (saved?.queued) {
        // No server id yet, so nothing can be selected from it until it syncs.
        toast("Saved on this device — it will sync when you are back online", "info");
        return;
      }
      toast(editing ? "Food updated" : "Food saved", "success");
      onSaved?.(saved);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      save.disabled = false;
    }
  });
  name.focus();
  return modal;
}

export function openFoodSearch({ onPick, title = "Add food" }) {
  const search = h("input", {
    class: "input",
    type: "search",
    placeholder: "Search the food database…",
    "aria-label": "Search food",
  });
  const results = h("div", { class: "list", style: { "max-height": "340px", overflow: "auto" } });

  const modal = openModal({ title, body: h("div", { class: "stack" }, field("Find food", search), results) });

  async function run() {
    results.replaceChildren(h("p", { class: "muted" }, "Searching…"));
    try {
      const foods = await api.get(`/foods?q=${encodeURIComponent(search.value.trim())}&limit=25`);
      results.replaceChildren();
      if (!foods.length) {
        results.appendChild(
          h("p", { class: "muted" }, "No matches. Add a custom food from the Nutrition screen.")
        );
        return;
      }
      for (const food of foods) {
        results.appendChild(
          h(
            "button",
            {
              class: "list-item",
              type: "button",
              style: {
                background: "none",
                border: "none",
                borderBottom: "3px solid #000",
                width: "100%",
                textAlign: "left",
                padding: "0.6rem 0",
                cursor: "pointer",
              },
              onclick: () => {
                modal.close();
                onPick(food);
              },
            },
            h(
              "span",
              { class: "grow" },
              h("strong", {}, food.name),
              h(
                "span",
                { class: "muted small mono" },
                `${Math.round(food.calories)} kcal / 100 g · P${food.protein} C${food.carbs} F${food.fat}`
              )
            ),
            h("span", { class: "tag" }, food.serving_label)
          )
        );
      }
    } catch (err) {
      results.replaceChildren(h("p", { class: "tag tag--red" }, err.message));
    }
  }

  let timer;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  });
  run();
  search.focus();
  return modal;
}
