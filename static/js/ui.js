/* Shared UI helpers: DOM building, toasts, modals, charts, formatting. */

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "style" && typeof value === "object") Object.assign(el.style, value);
    else if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "html") el.innerHTML = value;
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, value);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(4)) {
    if (child === null || child === undefined || child === false) continue;
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function frag(...children) {
  const f = document.createDocumentFragment();
  append(f, children);
  return f;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/* ---------- formatting ---------- */

export const nf = (value, digits = 0) =>
  Number(value ?? 0).toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

export const todayISO = () => {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
};

export function addDaysISO(iso, days) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

export function fmtDate(iso) {
  if (!iso) return "";
  return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
}

export function fmtDateLong(iso) {
  if (!iso) return "";
  return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

export function relDay(iso) {
  const today = todayISO();
  if (iso === today) return "Today";
  if (iso === addDaysISO(today, -1)) return "Yesterday";
  return fmtDateLong(iso);
}

export function monthKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/* ---------- toasts ---------- */

let toastStack = null;

export function toast(message, kind = "info", timeout = 3600) {
  if (!toastStack) {
    toastStack = h("div", { class: "toast-stack", role: "status", "aria-live": "polite" });
    document.body.appendChild(toastStack);
  }
  const node = h("div", { class: `toast toast--${kind}` }, message);
  toastStack.appendChild(node);
  setTimeout(() => {
    node.remove();
  }, timeout);
}

/* ---------- modal ---------- */

export function openModal({ title, body, footer, onClose }) {
  const dialog = h("dialog", { class: "modal" });
  const closeBtn = h(
    "button",
    { class: "icon-btn", type: "button", "aria-label": "Close dialog" },
    "✕"
  );
  const head = h("div", { class: "modal-head" }, h("h2", {}, title), closeBtn);
  const bodyEl = h("div", { class: "modal-body" });
  append(bodyEl, [body]);

  closeBtn.addEventListener("click", () => dialog.close());

  dialog.append(head, bodyEl);
  if (footer) {
    const foot = h("div", { class: "modal-foot" });
    append(foot, [footer]);
    dialog.append(foot);
  }

  dialog.addEventListener("close", () => {
    dialog.remove();
    onClose?.();
  });
  document.body.appendChild(dialog);
  dialog.showModal();

  return {
    dialog,
    body: bodyEl,
    close: () => dialog.close(),
  };
}

export function confirmDialog(message, { confirmLabel = "Delete", danger = true } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const cancel = h("button", { class: "button button--ghost", type: "button" }, "Cancel");
    const ok = h(
      "button",
      { class: `button ${danger ? "button--red" : ""}`, type: "button" },
      confirmLabel
    );
    const modal = openModal({
      title: "Please confirm",
      body: h("p", { class: "muted" }, message),
      footer: [cancel, ok],
      onClose: () => {
        if (!settled) resolve(false);
      },
    });
    cancel.addEventListener("click", () => modal.close());
    ok.addEventListener("click", () => {
      settled = true;
      modal.close();
      resolve(true);
    });
  });
}

/* ---------- small building blocks ---------- */

export function progressBar(label, value, target, color = "yellow") {
  const pct = target > 0 ? Math.min(100, (value / target) * 100) : 0;
  return h(
    "div",
    { class: "progress-row" },
    h(
      "div",
      { class: "progress-label" },
      h("span", {}, label),
      h("span", {}, `${nf(value)} / ${nf(target)} g`)
    ),
    h(
      "div",
      {
        class: "progress",
        role: "progressbar",
        "aria-label": label,
        "aria-valuemin": "0",
        "aria-valuemax": String(Math.round(target)),
        "aria-valuenow": String(Math.round(value)),
      },
      h("span", { class: `progress--${color}`, style: { width: `${pct}%` } })
    )
  );
}

export function statBlock(label, value, note) {
  return h(
    "div",
    { class: "stat" },
    h("div", { class: "stat-label" }, label),
    h("div", { class: "stat-value" }, value),
    note ? h("div", { class: "stat-note" }, note) : null
  );
}

export function emptyState(message, actionLabel, onAction) {
  return h(
    "div",
    { class: "empty" },
    h("p", {}, message),
    actionLabel && onAction
      ? h("button", { class: "button button--sm", type: "button", onclick: onAction }, actionLabel)
      : null
  );
}

export function field(labelText, input) {
  return h("div", { class: "field" }, h("label", {}, labelText), input);
}

export function select(options, value, attrs = {}) {
  const el = h("select", { class: "select", ...attrs });
  for (const opt of options) {
    const o = h("option", { value: opt.value }, opt.label);
    if (String(opt.value) === String(value)) o.selected = true;
    el.appendChild(o);
  }
  return el;
}

/* ---------- charts ---------- */

const SVG_NS = "http://www.w3.org/2000/svg";
function s(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

const COLORS = {
  black: "#000000",
  yellow: "#FFEB3B",
  blue: "#2196F3",
  red: "#FF5252",
  green: "#4CAF50",
  orange: "#FF9800",
};

export function lineChart(points, { color = "black", height = 170, format = nf } = {}) {
  const W = 320;
  const H = height;
  const pad = { l: 36, r: 8, t: 12, b: 24 };
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });

  if (!points || points.length < 2) {
    svg.appendChild(
      s("text", {
        x: W / 2,
        y: H / 2,
        "text-anchor": "middle",
        "font-family": "monospace",
        "font-size": "11",
        fill: "#555",
      })
    );
    svg.lastChild.textContent = "Not enough data yet";
    return h("div", { class: "chart" }, svg);
  }

  const values = points.map((p) => p.value);
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const span = max - min;
  min -= span * 0.1;
  max += span * 0.1;

  const x = (i) => pad.l + (i / (points.length - 1)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - min) / (max - min)) * (H - pad.t - pad.b);

  for (let i = 0; i <= 2; i += 1) {
    const gy = pad.t + (i / 2) * (H - pad.t - pad.b);
    svg.appendChild(
      s("line", {
        x1: pad.l,
        y1: gy,
        x2: W - pad.r,
        y2: gy,
        stroke: "#000",
        "stroke-width": "1",
        "stroke-dasharray": "4 4",
        opacity: "0.35",
      })
    );
  }

  const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(p.value)}`).join(" ");
  svg.appendChild(
    s("path", {
      d: path,
      fill: "none",
      stroke: COLORS[color] || COLORS.black,
      "stroke-width": "4",
      "stroke-linejoin": "round",
      "stroke-linecap": "round",
    })
  );

  points.forEach((p, i) => {
    svg.appendChild(
      s("rect", {
        x: x(i) - 4,
        y: y(p.value) - 4,
        width: "8",
        height: "8",
        fill: COLORS.black,
        stroke: "#FFFBEB",
        "stroke-width": "2",
      })
    );
  });

  svg.appendChild(
    s("text", {
      x: 2,
      y: pad.t + 8,
      "font-family": "monospace",
      "font-size": "9",
      fill: "#000",
    })
  );
  svg.lastChild.textContent = format(max);

  svg.appendChild(
    s("text", {
      x: 2,
      y: H - pad.b,
      "font-family": "monospace",
      "font-size": "9",
      fill: "#000",
    })
  );
  svg.lastChild.textContent = format(min);

  const first = s("text", {
    x: pad.l,
    y: H - 6,
    "font-family": "monospace",
    "font-size": "9",
    fill: "#333",
  });
  first.textContent = points[0].label || "";
  svg.appendChild(first);

  const last = s("text", {
    x: W - pad.r,
    y: H - 6,
    "text-anchor": "end",
    "font-family": "monospace",
    "font-size": "9",
    fill: "#333",
  });
  last.textContent = points[points.length - 1].label || "";
  svg.appendChild(last);

  return h("div", { class: "chart" }, svg);
}

export function barChart(items, { color = "blue", height = 150, format = nf } = {}) {
  const W = 320;
  const H = height;
  const pad = { l: 6, r: 6, t: 14, b: 22 };
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });
  const max = Math.max(1, ...items.map((i) => i.value));
  const slot = (W - pad.l - pad.r) / Math.max(1, items.length);
  const barW = Math.min(48, Math.max(6, slot * 0.62));

  items.forEach((item, i) => {
    const hgt = (item.value / max) * (H - pad.t - pad.b);
    const bx = pad.l + i * slot + (slot - barW) / 2;
    const by = H - pad.b - hgt;
    svg.appendChild(
      s("rect", {
        x: bx,
        y: by,
        width: barW,
        height: Math.max(hgt, item.value > 0 ? 3 : 0),
        fill: COLORS[color] || COLORS.blue,
        stroke: "#000",
        "stroke-width": "2.5",
      })
    );
    if (items.length <= 12) {
      const label = s("text", {
        x: bx + barW / 2,
        y: H - 6,
        "text-anchor": "middle",
        "font-family": "monospace",
        "font-size": "8",
        fill: "#000",
      });
      label.textContent = item.label;
      svg.appendChild(label);
    }
  });

  return h("div", { class: "chart" }, svg);
}

export function chartLegend(entries) {
  return h(
    "div",
    { class: "chart-legend" },
    entries.map((e) =>
      h(
        "span",
        {},
        h("span", { class: "legend-dot", style: { background: COLORS[e.color] || e.color } }),
        e.label
      )
    )
  );
}

export function errorMessage(err) {
  return err?.message || "Something went wrong";
}
