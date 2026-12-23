import * as api from "../api.js";
import { renderAnatomy } from "../anatomy.js";
import { exercisePhotos, loadExerciseIndex } from "../exercise-media.js";
import {
  confirmDialog,
  emptyState,
  field,
  h,
  openModal,
  select,
  toast,
} from "../ui.js";

const DIFFICULTIES = ["Beginner", "Intermediate", "Advanced"];
const TYPES = ["Compound", "Isolation"];

export async function renderExercises(root, ctx) {
  const [muscles, photoIndex] = await Promise.all([api.get("/muscles"), loadExerciseIndex()]);
  const muscleName = (slug) => muscles.find((m) => m.slug === slug)?.name || slug;
  const state = { muscle: null, q: "", favorites: false };

  const search = h("input", {
    class: "input",
    type: "search",
    placeholder: "Search exercises…",
    "aria-label": "Search exercises",
  });
  search.addEventListener("input", () => {
    state.q = search.value;
    load();
  });

  const favToggle = h(
    "button",
    { class: "chip", type: "button", "aria-pressed": "false" },
    "★ Favorites"
  );
  favToggle.addEventListener("click", () => {
    state.favorites = !state.favorites;
    favToggle.setAttribute("aria-pressed", String(state.favorites));
    load();
  });

  const listWrap = h("div", {});
  const anatomyWrap = h("div", { class: "card" });

  function drawAnatomy() {
    anatomyWrap.replaceChildren(
      h(
        "div",
        { class: "card-head" },
        h("h2", { class: "card-title" }, "Muscle map"),
        h(
          "span",
          { class: "tag tag--outline" },
          state.muscle ? `Filtered: ${muscleName(state.muscle)}` : "All muscles"
        )
      ),
      renderAnatomy(
        state.muscle,
        (slug) => {
          state.muscle = slug;
          drawAnatomy();
          if (slug) {
            const target = document.getElementById("exercise-filter-anchor");
            target?.scrollIntoView({ behavior: "smooth", block: "start" });
          }
          load();
        },
        muscles
      )
    );
  }

  async function load() {
    listWrap.replaceChildren(h("p", { class: "muted" }, "Loading exercises…"));
    const params = new URLSearchParams();
    if (state.muscle) params.set("muscle", state.muscle);
    if (state.q.trim()) params.set("q", state.q.trim());
    if (state.favorites) params.set("favorites", "true");
    try {
      const exercises = await api.get(`/exercises?${params.toString()}`);
      listWrap.replaceChildren();
      if (!exercises.length) {
        listWrap.appendChild(
          emptyState(
            state.muscle
              ? `No exercises found for ${muscleName(state.muscle)}.`
              : "No exercises match these filters.",
            "Clear filters",
            () => {
              state.muscle = null;
              state.q = "";
              search.value = "";
              state.favorites = false;
              favToggle.setAttribute("aria-pressed", "false");
              drawAnatomy();
              load();
            }
          )
        );
        return;
      }
      listWrap.appendChild(
        h(
          "div",
          { class: "grid grid-2" },
          exercises.map((ex) => {
            const [thumb] = exercisePhotos(photoIndex, ex).images;
            return h(
              "button",
              {
                type: "button",
                class: "card exercise-card",
                onclick: () => openDetail(ex, () => load()),
              },
              thumb
                ? h("img", {
                    class: "exercise-thumb",
                    src: thumb,
                    alt: "",
                    loading: "lazy",
                    decoding: "async",
                  })
                : null,
              h(
                "div",
                { class: "exercise-card-body" },
                h(
                  "div",
                  { class: "row row--between" },
                  h("span", { class: "tag" }, muscleName(ex.muscle)),
                  ex.favorite ? h("span", { class: "tag tag--yellow" }, "★") : null
                ),
                h("h3", {}, ex.name),
                h(
                  "span",
                  { class: "muted small mono" },
                  `${ex.equipment} · ${ex.type} · ${ex.difficulty}`
                )
              )
            );
          })
        )
      );
    } catch (err) {
      listWrap.replaceChildren(h("p", { class: "tag tag--red" }, err.message));
    }
  }

  function exerciseForm(existing) {
    const name = h("input", { class: "input", required: true, value: existing?.name || "" });
    const muscle = select(
      muscles.map((m) => ({ value: m.slug, label: m.name })),
      existing?.muscle || muscles[0]?.slug
    );
    const secondary = h("input", {
      class: "input",
      value: (existing?.secondary || []).join(", "),
      placeholder: "e.g. triceps, shoulders",
    });
    const equipment = h("input", {
      class: "input",
      value: existing?.equipment || "Bodyweight",
      placeholder: "Barbell, dumbbells, machine…",
    });
    const difficulty = select(
      DIFFICULTIES.map((d) => ({ value: d, label: d })),
      existing?.difficulty || "Beginner"
    );
    const type = select(
      TYPES.map((t) => ({ value: t, label: t })),
      existing?.type || "Compound"
    );
    const instructions = h("textarea", { class: "textarea", placeholder: "How to perform the movement" });
    instructions.value = existing?.instructions || "";

    const save = h("button", { class: "button", type: "submit" }, existing ? "Save exercise" : "Create exercise");
    const cancel = h("button", { class: "button button--ghost", type: "button" }, "Cancel");
    const form = h(
      "form",
      { class: "stack", novalidate: true },
      field("Name", name),
      h("div", { class: "field-row" }, field("Primary muscle", muscle), field("Difficulty", difficulty)),
      h("div", { class: "field-row" }, field("Type", type), field("Equipment", equipment)),
      field("Secondary muscles (comma separated slugs)", secondary),
      field("Instructions", instructions),
      h("div", { class: "modal-foot", style: { padding: "0.5rem 0 0", border: "none" } }, cancel, save)
    );
    const modal = openModal({ title: existing ? "Edit exercise" : "New custom exercise", body: form });
    cancel.addEventListener("click", () => modal.close());

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      const payload = {
        name: name.value.trim(),
        muscle: muscle.value,
        secondary: secondary.value
          .split(",")
          .map((s) => s.trim().toLowerCase().replace(/\s+/g, "_"))
          .filter(Boolean)
          .join(","),
        equipment: equipment.value.trim() || "Bodyweight",
        difficulty: difficulty.value,
        ex_type: type.value,
        instructions: instructions.value.trim(),
      };
      try {
        if (existing) await api.put(`/exercises/${existing.id}`, payload);
        else await api.post("/exercises", payload);
        modal.close();
        toast("Exercise saved", "success");
        load();
      } catch (err) {
        toast(err.message, "error");
      } finally {
        save.disabled = false;
      }
    });
    name.focus();
    return modal;
  }

  async function openDetail(exSummary, onChanged) {
    let ex;
    try {
      ex = await api.get(`/exercises/${exSummary.id}`);
    } catch (err) {
      toast(err.message, "error");
      return;
    }

    const photos = exercisePhotos(photoIndex, ex);
    const captions = photos.images.length > 1 ? ["Start", "End"] : ["Reference"];
    const media = photos.images.length
      ? h(
          "div",
          {},
          h(
            "div",
            { class: "exercise-frames" },
            photos.images.map((src, i) =>
              h(
                "figure",
                { class: "exercise-frame" },
                h("img", {
                  src,
                  alt: `${ex.name} — ${captions[i]?.toLowerCase() || "demonstration"} position`,
                  decoding: "async",
                }),
                h("figcaption", {}, captions[i] || "")
              )
            )
          ),
          photos.credit ? h("p", { class: "muted exercise-credit" }, photos.credit) : null
        )
      : h(
          "div",
          { class: "exercise-no-photo" },
          h("strong", {}, "No demonstration photo yet"),
          h("span", { class: "muted small" }, "This custom exercise has no image. Upload one below.")
        );

    const favBtn = h(
      "button",
      { class: "button button--sm button--white", type: "button" },
      ex.favorite ? "★ Favorited" : "☆ Add to favorites"
    );
    favBtn.addEventListener("click", async () => {
      const res = await api.post(`/exercises/${ex.id}/favorite`);
      if (res?.queued) {
        toast("Offline — the favourite change will sync automatically", "info");
        onChanged?.();
        modal.close();
        return;
      }
      toast(res.favorite ? "Added to favorites" : "Removed from favorites", "success");
      onChanged?.();
      modal.close();
    });

    const upload = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", class: "input" });
    upload.addEventListener("change", async () => {
      const file = upload.files?.[0];
      if (!file) return;
      const form = new FormData();
      form.append("file", file);
      try {
        await api.upload(`/exercises/${ex.id}/image`, form);
        toast("Image uploaded", "success");
        modal.close();
        onChanged?.();
      } catch (err) {
        toast(err.message, "error");
      }
    });

    const body = h(
      "div",
      { class: "stack" },
      media,
      h(
        "div",
        { class: "pill-row" },
        h("span", { class: "tag" }, ex.muscle_name || ex.muscle),
        h("span", { class: "tag tag--outline" }, ex.equipment),
        h("span", { class: "tag tag--outline" }, ex.type),
        h("span", { class: "tag tag--outline" }, ex.difficulty)
      ),
      ex.secondary?.length
        ? h("p", { class: "muted small" }, `Secondary: ${ex.secondary.map(muscleName).join(", ")}`)
        : null,
      h("h3", {}, "How to perform"),
      h("p", {}, ex.instructions || "No instructions recorded yet."),
      ex.custom
        ? h(
            "div",
            { class: "stack" },
            h("span", { class: "label" }, "Exercise image (stored on the server)"),
            upload,
            h(
              "button",
              {
                class: "button button--sm button--ghost",
                type: "button",
                onclick: async () => {
                  if (!(await confirmDialog(`Delete the custom exercise "${ex.name}"?`))) return;
                  await api.del(`/exercises/${ex.id}`);
                  toast("Exercise deleted", "success");
                  modal.close();
                  onChanged?.();
                },
              },
              "Delete custom exercise"
            )
          )
        : h("p", { class: "muted small" }, "Shared exercise from the library.")
    );

    const modal = openModal({
      title: ex.name,
      body,
      footer: [
        ex.custom
          ? h(
              "button",
              { class: "button button--sm button--ghost", type: "button", onclick: () => { modal.close(); exerciseForm(ex); } },
              "Edit"
            )
          : null,
        favBtn,
      ],
    });
  }

  const header = h(
    "div",
    { class: "page-head" },
    h(
      "div",
      {},
      h("span", { class: "eyebrow" }, "Reference"),
      h("h1", {}, "Exercise library"),
      h(
        "p",
        { class: "muted", style: { "margin-bottom": "0" } },
        "Pick a muscle on the map, or search the whole library."
      )
    ),
    h(
      "div",
      { class: "row" },
      h(
        "button",
        { class: "button button--yellow", type: "button", onclick: () => exerciseForm(null) },
        "＋ Custom exercise"
      )
    )
  );

  drawAnatomy();
  root.append(
    header,
    anatomyWrap,
    h(
      "div",
      { class: "row", id: "exercise-filter-anchor" },
      h("div", { style: { flex: "1 1 220px", "min-width": "0" } }, search),
      favToggle,
      h(
        "a",
        { class: "button button--ghost button--sm", href: "#/workouts" },
        "Go to workouts"
      )
    ),
    listWrap
  );

  await load();
}
