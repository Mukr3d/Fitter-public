/* Exercise demonstration photos from free-exercise-db (public domain). */

import { assetUrl } from "./config.js";

let indexPromise = null;

export function loadExerciseIndex() {
  if (!indexPromise) {
    indexPromise = fetch("/img/exercises/index.json", { credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : { exercises: {} }))
      .then((data) => data.exercises || {})
      .catch(() => ({}));
  }
  return indexPromise;
}

export function slugify(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Photos for one exercise: an uploaded image wins, otherwise the library set. */
export function exercisePhotos(index, exercise) {
  if (exercise.image) return { images: [assetUrl(exercise.image)], credit: "" };
  const entry = index[slugify(exercise.name)];
  if (!entry || !entry.images?.length) return { images: [], credit: "" };
  return { images: entry.images, credit: `Photo: ${entry.source} — free-exercise-db (public domain)` };
}
