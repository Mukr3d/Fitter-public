import * as api from "../api.js";
import {
  confirmDialog,
  field,
  h,
  nf,
  select,
  statBlock,
  toast,
  todayISO,
} from "../ui.js";
import { openWeightModal } from "./common.js";

const GOALS = [
  { value: "lose", label: "Fat loss" },
  { value: "maintain", label: "Maintenance" },
  { value: "gain", label: "Muscle gain" },
];

const ACTIVITY = [
  { value: "sedentary", label: "Sedentary — desk job, little exercise" },
  { value: "light", label: "Light — 1-2 sessions a week" },
  { value: "moderate", label: "Moderate — 3-4 sessions a week" },
  { value: "active", label: "Active — 5-6 sessions a week" },
  { value: "very_active", label: "Very active — daily training / physical job" },
];

const GENDERS = [
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "other", label: "Other / prefer not to say" },
];

export async function renderProfile(root, ctx) {
  const data = await api.get("/profile");
  const targets = data.targets;

  const name = h("input", { class: "input", value: data.full_name || "", required: true });
  const dob = h("input", { class: "input", type: "date", value: data.dob || "", max: todayISO() });
  const gender = select(GENDERS, data.gender);
  const height = h("input", {
    class: "input",
    type: "number",
    step: "0.5",
    min: "50",
    max: "260",
    value: data.height_cm || "",
    inputmode: "decimal",
  });
  const goal = select(GOALS, data.goal);
  const activity = select(ACTIVITY, data.activity_level);

  const overrides = data.overrides || {};
  const tCal = h("input", { class: "input", type: "number", min: "0", step: "10", value: overrides.calories ?? "", placeholder: String(targets.calculated.calories || "") });
  const tPro = h("input", { class: "input", type: "number", min: "0", step: "1", value: overrides.protein ?? "", placeholder: String(targets.calculated.protein || "") });
  const tCarb = h("input", { class: "input", type: "number", min: "0", step: "1", value: overrides.carbs ?? "", placeholder: String(targets.calculated.carbs || "") });
  const tFat = h("input", { class: "input", type: "number", min: "0", step: "1", value: overrides.fat ?? "", placeholder: String(targets.calculated.fat || "") });

  const saveBtn = h("button", { class: "button", type: "submit" }, "Save profile");

  const form = h(
    "form",
    { class: "stack", novalidate: true },
    h(
      "div",
      { class: "grid grid-2" },
      h(
        "fieldset",
        { class: "fieldset" },
        h("legend", {}, "Personal details"),
        h(
          "div",
          { class: "stack" },
          field("Full name", name),
          h("div", { class: "field-row" }, field("Date of birth", dob), field("Gender", gender)),
          h("div", { class: "field-row" }, field("Height (cm)", height), field("Goal", goal)),
          field("Activity level", activity)
        )
      ),
      h(
        "fieldset",
        { class: "fieldset" },
        h("legend", {}, "Nutrition targets"),
        h(
          "p",
          { class: "muted small" },
          "Leave a field empty to use the calculated value. Overrides apply immediately across the app."
        ),
        h(
          "div",
          { class: "field-row" },
          field("Calories", tCal),
          field("Protein g", tPro),
          field("Carbs g", tCarb),
          field("Fat g", tFat)
        ),
        h(
          "div",
          { class: "card card--yellow", style: { "box-shadow": "4px 4px 0 #000", "margin-top": "0.5rem" } },
          h("div", { class: "mono small" }, "Calculated: BMR ", h("strong", {}, nf(targets.bmr)), " kcal · TDEE ", h("strong", {}, nf(targets.tdee)), " kcal"),
          h(
            "div",
            { class: "mono small" },
            `Macros: ${nf(targets.calculated.protein)} g protein · ${nf(targets.calculated.carbs)} g carbs · ${nf(targets.calculated.fat)} g fat`
          )
        )
      )
    ),
    h("div", { class: "row" }, saveBtn)
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    saveBtn.disabled = true;
    try {
      await api.put("/profile", {
        full_name: name.value.trim(),
        dob: dob.value || null,
        gender: gender.value,
        height_cm: height.value ? Number(height.value) : null,
        goal: goal.value,
        activity_level: activity.value,
        target_calories: tCal.value ? Number(tCal.value) : null,
        target_protein: tPro.value ? Number(tPro.value) : null,
        target_carbs: tCarb.value ? Number(tCarb.value) : null,
        target_fat: tFat.value ? Number(tFat.value) : null,
      });
      const me = await api.get("/auth/me");
      ctx.setUser(me);
      toast("Profile saved", "success");
      ctx.reload();
    } catch (err) {
      toast(err.message, "error");
    } finally {
      saveBtn.disabled = false;
    }
  });

  const weights = data.weights || [];
  const weightTable = weights.length
    ? h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          {},
          h(
            "thead",
            {},
            h("tr", {}, h("th", {}, "Date"), h("th", {}, "Weight"), h("th", {}, "Body fat"), h("th", {}, "Note"), h("th", {}, ""))
          ),
          h(
            "tbody",
            {},
            weights.map((entry) =>
              h(
                "tr",
                {},
                h("td", { class: "mono" }, entry.date),
                h("td", {}, `${nf(entry.weight_kg, 1)} kg`),
                h("td", {}, entry.body_fat ? `${nf(entry.body_fat, 1)} %` : "—"),
                h("td", { class: "small" }, entry.note || "—"),
                h(
                  "td",
                  {},
                  h(
                    "button",
                    {
                      class: "icon-btn",
                      type: "button",
                      "aria-label": `Delete weight entry from ${entry.date}`,
                      onclick: async () => {
                        if (!(await confirmDialog(`Delete the weight entry from ${entry.date}?`))) return;
                        await api.del(`/weights/${entry.id}`, { ifVersion: entry.version });
                        toast("Entry deleted", "success");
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
    : h("p", { class: "muted" }, "No weight entries yet.");

  root.append(
    h(
      "div",
      { class: "page-head" },
      h(
        "div",
        {},
        h("span", { class: "eyebrow" }, "Your account"),
        h("h1", {}, data.full_name || data.username),
        h("p", { class: "muted", style: { "margin-bottom": "0" } }, `@${data.username}`)
      ),
      h(
        "button",
        { class: "button button--yellow", type: "button", onclick: () => openWeightModal(ctx) },
        "⚖ Log weight"
      )
    ),
    h(
      "div",
      { class: "stat-row" },
      statBlock("Current weight", data.current_weight ? `${nf(data.current_weight, 1)} kg` : "—", data.current_weight_date || "not logged"),
      statBlock("BMI", targets.bmi ? nf(targets.bmi, 1) : "—", targets.bmi && targets.bmi >= 25 ? "above 25" : "healthy range check"),
      statBlock("BMR", targets.bmr ? nf(targets.bmr) : "—", "kcal at rest"),
      statBlock("Target", nf(targets.effective.calories), "kcal / day")
    ),
    form,
    h(
      "section",
      { class: "card" },
      h("div", { class: "card-head" }, h("h2", { class: "card-title" }, "Weight history")),
      weightTable
    )
  );
}
