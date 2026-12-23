/* Selectable front/back muscle map drawn from flat SVG shapes. */

import { h } from "./ui.js";

const NS = "http://www.w3.org/2000/svg";

function shape(tag, attrs) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

const FRONT = [
  { slug: "shoulders", name: "Shoulders", shapes: [
    ["ellipse", { cx: 56, cy: 80, rx: 17, ry: 16 }],
    ["ellipse", { cx: 144, cy: 80, rx: 17, ry: 16 }],
  ]},
  { slug: "chest", name: "Chest", shapes: [
    ["path", { d: "M78,68 Q100,62 100,76 L100,100 Q86,104 78,99 Q72,83 78,68 Z" }],
    ["path", { d: "M122,68 Q100,62 100,76 L100,100 Q114,104 122,99 Q128,83 122,68 Z" }],
  ]},
  { slug: "abs", name: "Abs", shapes: [
    ["path", { d: "M86,102 L114,102 Q116,132 111,158 L89,158 Q84,132 86,102 Z" }],
  ]},
  { slug: "obliques", name: "Obliques", shapes: [
    ["path", { d: "M71,104 L85,104 L87,156 L74,150 Q69,128 71,104 Z" }],
    ["path", { d: "M129,104 L115,104 L113,156 L126,150 Q131,128 129,104 Z" }],
  ]},
  { slug: "biceps", name: "Biceps", shapes: [
    ["ellipse", { cx: 46, cy: 116, rx: 12, ry: 25 }],
    ["ellipse", { cx: 154, cy: 116, rx: 12, ry: 25 }],
  ]},
  { slug: "forearms", name: "Forearms", shapes: [
    ["ellipse", { cx: 34, cy: 166, rx: 10, ry: 26 }],
    ["ellipse", { cx: 166, cy: 166, rx: 10, ry: 26 }],
  ]},
  { slug: "quads", name: "Quadriceps", shapes: [
    ["path", { d: "M73,176 L91,176 L93,248 L76,248 Q71,210 73,176 Z" }],
    ["path", { d: "M127,176 L109,176 L107,248 L124,248 Q129,210 127,176 Z" }],
  ]},
  { slug: "adductors", name: "Adductors", shapes: [
    ["path", { d: "M93,180 L99,180 L99,238 L94,238 Z" }],
    ["path", { d: "M107,180 L101,180 L101,238 L106,238 Z" }],
  ]},
];

const BACK = [
  { slug: "traps", name: "Traps", shapes: [
    ["path", { d: "M100,58 L126,72 L118,96 L100,88 L82,96 L74,72 Z" }],
  ]},
  { slug: "back", name: "Upper back", shapes: [
    ["path", { d: "M83,92 L117,92 L115,124 L85,124 Z" }],
  ]},
  { slug: "lats", name: "Lats", shapes: [
    ["path", { d: "M72,88 L83,92 L85,126 L76,148 L68,124 Z" }],
    ["path", { d: "M128,88 L117,92 L115,126 L124,148 L132,124 Z" }],
  ]},
  { slug: "lower_back", name: "Lower back", shapes: [
    ["path", { d: "M86,126 L114,126 L112,148 L88,148 Z" }],
  ]},
  { slug: "shoulders", name: "Shoulders", shapes: [
    ["ellipse", { cx: 56, cy: 80, rx: 17, ry: 16 }],
    ["ellipse", { cx: 144, cy: 80, rx: 17, ry: 16 }],
  ]},
  { slug: "triceps", name: "Triceps", shapes: [
    ["ellipse", { cx: 46, cy: 116, rx: 12, ry: 25 }],
    ["ellipse", { cx: 154, cy: 116, rx: 12, ry: 25 }],
  ]},
  { slug: "forearms", name: "Forearms", shapes: [
    ["ellipse", { cx: 34, cy: 166, rx: 10, ry: 26 }],
    ["ellipse", { cx: 166, cy: 166, rx: 10, ry: 26 }],
  ]},
  { slug: "glutes", name: "Glutes", shapes: [
    ["path", { d: "M76,152 L98,152 L99,188 Q86,194 76,186 Q71,168 76,152 Z" }],
    ["path", { d: "M124,152 L102,152 L101,188 Q114,194 124,186 Q129,168 124,152 Z" }],
  ]},
  { slug: "hamstrings", name: "Hamstrings", shapes: [
    ["path", { d: "M74,192 L96,192 L94,252 L78,252 Q70,222 74,192 Z" }],
    ["path", { d: "M126,192 L104,192 L106,252 L122,252 Q130,222 126,192 Z" }],
  ]},
  { slug: "calves", name: "Calves", shapes: [
    ["ellipse", { cx: 84, cy: 292, rx: 12, ry: 32 }],
    ["ellipse", { cx: 116, cy: 292, rx: 12, ry: 32 }],
  ]},
];

function outlineFront() {
  return [
    shape("circle", { cx: 100, cy: 30, r: 19, class: "body-outline" }),
    shape("rect", { x: 94, y: 46, width: 12, height: 12, class: "body-outline" }),
    shape("path", {
      d: "M62,64 Q100,52 138,64 L144,120 L130,160 L70,160 L56,120 Z",
      class: "body-outline",
    }),
    shape("path", { d: "M74,160 L98,160 L96,262 L78,262 Z", class: "body-outline" }),
    shape("path", { d: "M102,160 L126,160 L122,262 L104,262 Z", class: "body-outline" }),
    shape("path", { d: "M79,260 L96,260 L92,342 L82,342 Z", class: "body-outline" }),
    shape("path", { d: "M104,260 L121,260 L118,342 L108,342 Z", class: "body-outline" }),
    shape("rect", { x: 28, y: 88, width: 22, height: 140, rx: 10, class: "body-outline" }),
    shape("rect", { x: 150, y: 88, width: 22, height: 140, rx: 10, class: "body-outline" }),
    shape("circle", { cx: 33, cy: 238, r: 10, class: "body-outline" }),
    shape("circle", { cx: 167, cy: 238, r: 10, class: "body-outline" }),
  ];
}

function outlineBack() {
  return [
    shape("circle", { cx: 100, cy: 30, r: 19, class: "body-outline" }),
    shape("rect", { x: 94, y: 46, width: 12, height: 12, class: "body-outline" }),
    shape("path", {
      d: "M62,64 Q100,52 138,64 L144,120 L130,160 L70,160 L56,120 Z",
      class: "body-outline",
    }),
    shape("path", { d: "M74,160 L98,160 L96,262 L78,262 Z", class: "body-outline" }),
    shape("path", { d: "M102,160 L126,160 L122,262 L104,262 Z", class: "body-outline" }),
    shape("path", { d: "M79,260 L96,260 L92,342 L82,342 Z", class: "body-outline" }),
    shape("path", { d: "M104,260 L121,260 L118,342 L108,342 Z", class: "body-outline" }),
    shape("rect", { x: 28, y: 88, width: 22, height: 140, rx: 10, class: "body-outline" }),
    shape("rect", { x: 150, y: 88, width: 22, height: 140, rx: 10, class: "body-outline" }),
    shape("circle", { cx: 33, cy: 238, r: 10, class: "body-outline" }),
    shape("circle", { cx: 167, cy: 238, r: 10, class: "body-outline" }),
  ];
}

function figure(defs, selected, onSelect, label, caption) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 200 356");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `${label} muscle map`);

  const outlines = label === "Front" ? outlineFront() : outlineBack();
  outlines.forEach((node) => svg.appendChild(node));

  for (const muscle of defs) {
    for (const [tag, attrs] of muscle.shapes) {
      const node = shape(tag, {
        ...attrs,
        class: "muscle-shape",
        role: "button",
        tabindex: "0",
        "aria-label": `${muscle.name} exercises`,
        "aria-pressed": selected === muscle.slug ? "true" : "false",
        "data-muscle": muscle.slug,
      });
      node.addEventListener("click", () => onSelect(selected === muscle.slug ? null : muscle.slug));
      node.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(selected === muscle.slug ? null : muscle.slug);
        }
      });
      svg.appendChild(node);
    }
  }

  return h(
    "div",
    { class: "anatomy-figure" },
    svg,
    h("div", { class: "anatomy-caption" }, caption)
  );
}

export function renderAnatomy(selected, onSelect, muscles = []) {
  const bySlug = new Map(muscles.map((m) => [m.slug, m]));
  const label = (slug) => bySlug.get(slug)?.name || slug;

  const front = FRONT.map((m) => ({ ...m, name: label(m.slug) }));
  const back = BACK.map((m) => ({ ...m, name: label(m.slug) }));

  const legend = h(
    "div",
    { class: "stack" },
    h("div", { class: "muscle-legend" },
      muscles
        .filter((m) => m.region === "front")
        .map((m) =>
          h(
            "button",
            {
              type: "button",
              class: "chip",
              "aria-pressed": selected === m.slug ? "true" : "false",
              onclick: () => onSelect(selected === m.slug ? null : m.slug),
            },
            m.name
          )
        )
    ),
    h("div", { class: "muscle-legend" },
      muscles
        .filter((m) => m.region === "back")
        .map((m) =>
          h(
            "button",
            {
              type: "button",
              class: "chip",
              "aria-pressed": selected === m.slug ? "true" : "false",
              onclick: () => onSelect(selected === m.slug ? null : m.slug),
            },
            m.name
          )
        )
    ),
    selected
      ? h(
          "button",
          { type: "button", class: "button button--ghost button--sm", onclick: () => onSelect(null) },
          `Clear ${label(selected)} filter`
        )
      : h("p", { class: "muted small" }, "Tap a muscle group to filter the exercise library.")
  );

  return h(
    "div",
    { class: "anatomy" },
    h(
      "div",
      { class: "anatomy-figures" },
      figure(front, selected, onSelect, "Front", "Front"),
      figure(back, selected, onSelect, "Back", "Back")
    ),
    legend,
    h(
      "figure",
      { class: "anatomy-plate" },
      h("img", {
        src: "/img/anatomy-plate.svg",
        alt: "Labelled front and back views of the human muscular system",
        decoding: "async",
      }),
      h(
        "figcaption",
        {},
        "Muscle reference — OpenStax Anatomy and Physiology, CC BY 4.0 (via Wikimedia Commons)"
      )
    )
  );
}
