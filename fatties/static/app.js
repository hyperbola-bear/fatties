"use strict";

const NUTRIENTS = [
  { key: "kcal", label: "Calories", short: "kcal", unit: "" },
  { key: "carbs_g", label: "Carbs", short: "carbs", unit: "g" },
  { key: "protein_g", label: "Protein", short: "protein", unit: "g", goal: true },
  { key: "fat_g", label: "Fat", short: "fat", unit: "g" },
  { key: "sugar_g", label: "Sugar", short: "sugar", unit: "g" },
];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const state = { config: null, people: [], me: null, view: "log", day: null, period: "day", estimate: null, drafts: [], uploads: [] };
const $ = (id) => document.getElementById(id);

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch (_) {
    return null;
  }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === "class") node.className = value;
    else if (name === "style") node.style.cssText = value;
    else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value);
  }
  for (const child of children.flat()) if (child) node.append(child instanceof Node ? child : document.createTextNode(child));
  return node;
}

const fmt = (n) => Math.round(n).toLocaleString();
const amount = (n, unit) => `${fmt(n)}${unit}`;
const personColor = (person) => `var(--person-${(state.people.indexOf(person) % 2) + 1})`;

// A failed request carries the HTTP status, or 0 when the server was never reached or took longer than timeout ms.
async function api(path, options = {}) {
  const { timeout, ...init } = options;
  const controller = timeout ? new AbortController() : null;
  const timer = controller && setTimeout(() => controller.abort(), timeout);
  let response;
  try { response = await fetch(path, controller ? { ...init, signal: controller.signal } : init); }
  catch (_) {
    const message = controller?.signal.aborted ? "The connection timed out" : "Couldn't reach Fatties";
    throw Object.assign(new Error(message), { status: 0 });
  } finally { clearTimeout(timer); }
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = body.detail;
    const message = typeof detail === "string" ? detail : detail?.message || (Array.isArray(detail) ? detail.map((d) => d.msg).join("; ") : `HTTP ${response.status}`);
    // A session that ran out or was signed out by a password change: back to the login screen.
    if (response.status === 401 && path !== "/api/login") showLogin(detail);
    throw Object.assign(new Error(message), { status: response.status, detail });
  }
  return body;
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (node.hidden = true), 2600);
}

function shiftDate(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function dateLabel(iso, withWeekday = true) {
  const d = new Date(`${iso}T00:00:00Z`);
  const opts = { day: "numeric", month: "short", timeZone: "UTC" };
  if (withWeekday) opts.weekday = "short";
  const text = d.toLocaleDateString(undefined, opts);
  if (iso === state.config.today) return `Today, ${text}`;
  if (iso === shiftDate(state.config.today, -1)) return `Yesterday, ${text}`;
  return text;
}

// ---------- tooltip ----------

function showTip(event, lines) {
  const tip = $("tooltip");
  tip.replaceChildren(...lines.map((line, i) => el("div", i === 0 ? { style: "font-weight:600" } : {}, line)));
  tip.hidden = false;
  const x = Math.min(window.innerWidth - tip.offsetWidth - 8, event.clientX + 12);
  const y = Math.max(8, event.clientY - tip.offsetHeight - 12);
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${y}px`;
}
const hideTip = () => ($("tooltip").hidden = true);
document.addEventListener("scroll", hideTip, { passive: true });

// ---------- progress bars ----------

function progressRow(n, consumed, target, color) {
  const scale = Math.max(consumed, target) || 1;
  const within = Math.min(consumed, target);
  const over = consumed > target && !n.goal;
  const track = el("div", { class: "track" });
  track.append(el("div", { class: "fill", style: `width:${(within / scale) * 100}%;background:${color}` }));
  if (consumed > target) {
    const start = (target / scale) * 100;
    if (over) track.append(el("div", { class: "fill-over", style: `left:calc(${start}% + 2px);width:calc(${100 - start}% - 2px)` }));
    else track.append(el("div", { class: "fill", style: `left:calc(${start}% + 2px);width:calc(${100 - start}% - 2px);background:${color};opacity:.55` }));
    track.append(el("div", { class: "target-tick", style: `left:calc(${start}% - 1px)` }));
  }
  const left = target - consumed;
  let note;
  if (left >= 0) note = el("span", {}, n.goal ? `${amount(left, n.unit)} to go` : `${amount(left, n.unit)} left`);
  else note = el("span", { class: n.goal ? "good-text" : "over-text" }, n.goal ? `goal met` : `${amount(-left, n.unit)} over`);
  return el(
    "div",
    { class: "bar-row" },
    el("span", { class: "name" }, n.label),
    track,
    el("span", { class: "value" }, `${fmt(consumed)} / ${amount(target, n.unit)} · `, note),
  );
}

function longDate(iso) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function card(...children) {
  return el("article", { class: "card panel" }, el("div", { class: "card-body" }, ...children));
}
function field(text, control, extra = {}) {
  return el("fieldset", { class: "fieldset", ...extra }, el("legend", { class: "fieldset-legend" }, text), control);
}

function planLine(plan) {
  if (!plan) return null;
  const parts = [`Plan day ${plan.day_number}`];
  if (plan.weight_kg && plan.target_weight_kg) parts.push(`${plan.weight_kg} → ${plan.target_weight_kg} kg`);
  if (plan.finish_on) parts.push(`goal around ${longDate(plan.finish_on)}`);
  return el("p", { class: "hint" }, parts.join(" · "));
}

function noPlanText(person) {
  return person.plan ? "This day is before the plan started." : person.id === state.me
    ? "No plan yet. Enter your current and target weight in Plan." : "No plan yet. Your partner can set one from their own account.";
}

function dayCard(entry) {
  const { person, consumed, target, meals } = entry;
  const color = personColor(state.people.find((p) => p.id === person.id));
  const head = el("div", { class: "person-head" }, el("span", { class: "dot", style: `background:${color}` }), el("h3", {}, person.name));
  const mealList = meals.length ? el("ul", { class: "list meals" }, meals.map(mealRow)) : el("p", { class: "empty" }, "Nothing logged.");
  if (!target) {
    return card(
      head,
      el("div", { class: "hero" }, el("strong", {}, fmt(consumed.kcal)), el("span", {}, "kcal eaten")),
      el("p", { class: "hint" }, NUTRIENTS.slice(1).map((n) => `${n.label} ${amount(consumed[n.key], n.unit)}`).join(" · ")),
      el("p", { class: "hint" }, noPlanText(person)),
      mealList,
    );
  }
  const left = target.kcal - consumed.kcal;
  return card(
    head,
    planLine(entry.plan),
    el(
      "div",
      { class: "hero" },
      el("strong", { class: left < 0 ? "over-text" : null }, fmt(Math.abs(left))),
      el("span", {}, left < 0 ? `kcal over the ${fmt(target.kcal)} target` : `kcal left of ${fmt(target.kcal)}`),
    ),
    el("div", { class: "bars" }, NUTRIENTS.map((n) => progressRow(n, consumed[n.key], target[n.key], color))),
    mealList,
  );
}


// ---------- plan ----------

const PACES = [
  [0.25, "Gentle, 0.25 kg a week"],
  [0.5, "Steady, 0.5 kg a week"],
  [0.75, "Faster, 0.75 kg a week"],
  [1, "Fast, 1 kg a week"],
];
const EXERCISE = [
  ["sedentary", "Little exercise"],
  ["light", "1–3 times a week"],
  ["moderate", "3–5 times a week"],
  ["active", "6–7 times a week"],
];

function options(pairs, selected) {
  return pairs.map(([value, label]) => el("option", { value, selected: String(value) === String(selected) }, label));
}

function currentPlan(person) {
  const plan = person.plan;
  if (!plan) return el("p", { class: "hint" }, person.id === state.me ? "No plan yet. Fill this in and start one; Track comparisons begin from that day." : "Your partner has not started a plan yet.");
  const d = plan.details;
  const t = plan.targets;
  return el(
    "div",
    { class: "plan-now" },
    el("strong", {}, `Plan since ${longDate(plan.starts_on)}`),
    el("span", {}, `${d.weight_kg} → ${d.target_weight_kg} kg at about ${d.pace_kg_per_week} kg a week, goal around ${longDate(d.finish_on)}.`),
    el("span", {}, `Daily: ${fmt(t.kcal)} kcal · carbs ${fmt(t.carbs_g)}g · protein ${fmt(t.protein_g)}g · fat ${fmt(t.fat_g)}g · sugar under ${fmt(t.sugar_g)}g${d.adjusted ? " (adjusted by hand)" : ""}.`),
  );
}

function planCard(person) {
  if (person.id !== state.me) return card(el("div", { class: "person-head" }, el("span", { class: "dot", style: `background:${personColor(person)}` }), el("h3", {}, person.name)), currentPlan(person), el("p", { class: "hint" }, "Your partner's plan is read-only."));
  const color = personColor(person);
  const last = person.plan?.details || {};
  const status = el("p", { class: "status-text", role: "status" });
  const result = el("div", { class: "plan-result" });
  const number = (value, attrs = {}) => el("input", { class: "input", type: "number", inputmode: "decimal", value: value ?? "", ...attrs });
  const form = {
    weight_kg: number(last.weight_kg, { step: 0.1, placeholder: "kg" }),
    target_weight_kg: number(last.target_weight_kg, { step: 0.1, placeholder: "kg" }),
    height_cm: number(last.height_cm, { step: 1, placeholder: "cm" }),
    age: number(last.age, { step: 1, inputmode: "numeric" }),
    sex: el("select", { class: "select" }, options([["female", "Female"], ["male", "Male"]], last.sex)),
    activity: el("select", { class: "select" }, options(EXERCISE, last.activity || "moderate")),
    pace_kg_per_week: el("select", { class: "select" }, options(PACES, last.target_date ? 0.5 : last.pace_kg_per_week || 0.5)),
    target_date: el("input", { class: "input", type: "date", value: last.target_date || "", min: shiftDate(state.config.today, 7) }),
  };
  const inputs = () => {
    const body = {};
    for (const [key, node] of Object.entries(form)) {
      if (node.value === "") continue;
      body[key] = ["sex", "activity", "target_date"].includes(key) ? node.value : Number(node.value);
    }
    return body;
  };
  const fail = (error) => {
    status.className = "status-text error";
    status.textContent = error.message;
  };

  const workOut = async () => {
    status.className = "status-text";
    status.textContent = "";
    let preview;
    try {
      preview = await api("/api/plan/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(inputs()) });
    } catch (error) {
      result.replaceChildren();
      return fail(error);
    }
    const p = preview.plan;
    const fields = {};
    const targetField = (n) => {
      fields[n.key] = el("input", { class: "input", type: "number", inputmode: "numeric", min: 0, step: 1, value: preview.targets[n.key] });
      return field(`${n.label}${n.unit ? " g" : " kcal"}${n.goal ? ", at least" : ", at most"}`, fields[n.key]);
    };
    const start = async () => {
      const targets = Object.fromEntries(NUTRIENTS.map((n) => [n.key, Number(fields[n.key].value)]));
      try {
        const updated = await api(`/api/people/${person.id}/plan`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inputs: inputs(), targets }),
        });
        Object.assign(person, updated);
      } catch (error) {
        return fail(error);
      }
      toast(`${person.name}'s plan starts today`);
      loadTargets();
    };
    result.replaceChildren(
      el(
        "div",
        { class: "plan-preview" },
        el("div", { class: "hero" }, el("strong", {}, fmt(preview.targets.kcal)), el("span", {}, "kcal a day")),
        el(
          "p",
          { class: "hint" },
          `You burn about ${fmt(p.maintenance_kcal)} kcal a day. Eating ${fmt(p.deficit_kcal)} less loses about ${p.pace_kg_per_week} kg a week, ` +
            `so ${p.weight_kg} → ${p.target_weight_kg} kg takes about ${Math.ceil(p.weeks)} weeks: around ${longDate(p.finish_on)}.`,
        ),
        p.notes.length ? el("ul", { class: "hint notes" }, p.notes.map((note) => el("li", {}, note))) : null,
        el("p", { class: "hint" }, "Daily targets. You can adjust them before starting."),
        el("div", { class: "form-grid" }, NUTRIENTS.map(targetField)),
        el("button", { class: "btn btn-primary", onclick: start }, person.plan ? "Start new plan from today" : "Start plan today"),
        person.plan ? el("p", { class: "hint" }, "Days before today keep the old plan's targets.") : null,
      ),
    );
    result.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  return card(
    el("div", { class: "person-head" }, el("span", { class: "dot", style: `background:${color}` }), el("h3", {}, person.name)),
    currentPlan(person),
    el("div", { class: "form-grid" }, field("Current weight (kg)", form.weight_kg), field("Target weight (kg)", form.target_weight_kg)),
    el("div", { class: "form-grid" }, field("Height (cm)", form.height_cm), field("Age", form.age), field("Sex", form.sex)),
    el("div", { class: "form-grid" }, field("Exercise", form.activity), field("Pace", form.pace_kg_per_week)),
    field("Reach it by (optional, replaces pace)", form.target_date),
    el("button", { class: "btn btn-soft btn-primary", onclick: workOut }, "Work out my targets"),
    status,
    result,
    el("p", { class: "hint" }, "Protein 1.8 g per kg of target weight, fat about 27% of calories, sugar under 10% (WHO), carbs the rest. Pace is capped at 1% of body weight a week. A starting point, not medical advice."),
  );
}

async function loadTargets() {
  state.people = await api("/api/people");
  if (state.view !== "targets") return;
  $("target-people").replaceChildren(...state.people.map(planCard));
}


// ---------- identity and meals ----------
function renderWho() {
  const person = state.people.find((p) => p.id === state.me);
  $("who").replaceChildren(...(person ? [el("span", { class: "initials", "aria-hidden": "true" }, person.name.slice(0, 2)), el("span", {}, person.name)] : []));
  $("who").hidden = false;
}

function mealRow(meal) {
  const t = meal.totals;
  return el("li", { class: "list-row meal" },
    el("div", { class: "list-col-grow" },
      el("a", { class: "meal-link", href: `/?meal=${meal.id}`, onclick: (e) => { e.preventDefault(); openMeal(meal.id); } }, meal.title),
      el("div", { class: "meta" }, [meal.eaten_at.slice(11, 16), meal.meal_type].filter(Boolean).join(" · ")),
      el("div", { class: "macros" }, `${fmt(t.kcal)} kcal · C ${fmt(t.carbs_g)}g · P ${fmt(t.protein_g)}g · F ${fmt(t.fat_g)}g · S ${fmt(t.sugar_g)}g`)),
    meal.person_id === state.me ? el("button", { class: "btn btn-ghost btn-sm", "aria-label": `Delete ${meal.title}`, onclick: async () => {
      if (!confirm(`Delete "${meal.title}" and its photo?`)) return;
      try { await api(`/api/meals/${meal.id}`, { method: "DELETE" }); toast("Meal deleted"); loadTrack(); }
      catch (error) { toast(error.message); }
    } }, "Delete") : null);
}

async function openMeal(id) {
  show("meal");
  history.replaceState(null, "", `/?meal=${id}`);
  $("meal-detail").replaceChildren(el("p", { class: "status-text" }, "Loading meal…"));
  try {
    const meal = await api(`/api/meals/${id}`);
    if (state.view !== "meal") return;
    const node = card(el("h2", { class: "card-title" }, meal.title),
      el("p", { class: "hint" }, `${meal.person.name} · Eaten ${longDate(meal.eaten_on)} at ${meal.eaten_at.slice(11, 16)}`),
      meal.has_photo ? el("img", { class: "meal-photo", src: `/api/meals/${id}/photo`, alt: meal.title,
        onerror: (e) => { e.target.replaceWith(el("p", { class: "hint" }, "Photo temporarily unavailable.")); } })
        : el("p", { class: "photo-placeholder" }, "No photo saved for this meal"),
      el("p", {}, NUTRIENTS.map((n) => `${n.label} ${amount(meal.totals[n.key], n.unit)}`).join(" · ")),
      meal.note ? el("p", { class: "hint" }, meal.note) : null,
      el("ul", { class: "notes" }, meal.items.map((item) => el("li", {}, `${item.name} · ${item.portion} · ${fmt(item.kcal)} kcal`))));
    if (meal.person_id === state.me) node.firstChild.append(el("button", { class: "btn btn-ghost danger", onclick: async () => {
      if (!confirm(`Delete "${meal.title}" and its photo?`)) return;
      try { await api(`/api/meals/${id}`, { method: "DELETE" }); show("track"); }
      catch (error) { toast(error.message); }
    } }, "Delete my meal"));
    $("meal-detail").replaceChildren(node);
  } catch (error) {
    if (error.status !== 401) $("meal-detail").replaceChildren(card(el("p", {}, error.message)));
  }
}

// ---------- Track ----------
let trackRequest = 0;
function periodDate(iso, period, direction) {
  const d = new Date(`${iso}T00:00:00Z`);
  if (period === "day" || period === "week") return shiftDate(iso, direction * (period === "week" ? 7 : 1));
  d.setUTCDate(1);
  if (period === "month") d.setUTCMonth(d.getUTCMonth() + direction);
  else { d.setUTCMonth(0); d.setUTCFullYear(d.getUTCFullYear() + direction); }
  return d.toISOString().slice(0, 10);
}

async function loadTrack() {
  const request = ++trackRequest;
  const date = state.day, period = state.period;
  $("track-date").value = date;
  $("track-period").value = period;
  $("track-status").textContent = "Loading…";
  $("track-people").replaceChildren();
  $("track-compare").hidden = true;
  try {
    const data = await api(`/api/track?period=${period}&date=${date}`);
    if (request !== trackRequest || state.view !== "track") return;
    $("track-label").textContent = period === "day" ? dateLabel(date) : period === "year" ? date.slice(0, 4) :
      period === "month" ? new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" }) :
      `${longDate(data.start)} – ${longDate(data.end)}`;
    $("track-status").textContent = "";
    $("track-people").replaceChildren(...data.people.map((entry) => period === "day" ? dayCard(entry) : periodCard(entry, data)));
    if (period !== "day") renderCompare(data);
  } catch (error) {
    if (request === trackRequest) $("track-status").textContent = error.message;
  }
}

function barPath(x, yTop, width, height, radius, fill) {
  if (height <= 0) return null;
  const r = Math.min(radius, height, width / 2);
  return svg("path", { d: `M${x},${yTop + height} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + width - r} Q${x + width},${yTop} ${x + width},${yTop + r} V${yTop + height} Z`, fill, "pointer-events": "none" });
}

function periodChart(entry, period) {
  const color = personColor(state.people.find((p) => p.id === entry.person.id));
  const buckets = period === "year" ? entry.buckets : entry.days;
  const W = 480, H = 180, left = 5, right = 5, top = 12, bottom = 26;
  const max = Math.max(1, ...buckets.map((b) => Math.max(b.consumed.kcal, b.target?.kcal || 0))) * 1.12;
  const y = (v) => top + (H - top - bottom) * (1 - v / max);
  const slot = (W - left - right) / buckets.length, width = Math.min(25, slot * 0.65);
  const base = y(0), nodes = [];
  for (const fraction of [0.5, 1]) nodes.push(svg("line", { class: "grid", x1: left, x2: W - right, y1: y(max * fraction), y2: y(max * fraction) }));
  buckets.forEach((bucket, i) => {
    const x = left + slot * i, cx = x + slot / 2, kcal = bucket.consumed.kcal;
    const target = bucket.target?.kcal, future = bucket.date > state.config.today;
    if (bucket.logged && !future) {
      const within = target == null ? kcal : Math.min(kcal, target);
      nodes.push(barPath(cx - width / 2, y(within), width, base - y(within), 3, color));
      if (target != null && kcal > target) nodes.push(barPath(cx - width / 2, y(kcal), width, y(target) - y(kcal), 3, "var(--over)"));
      if (kcal === 0) nodes.push(svg("circle", { cx, cy: base, r: 2, fill: color }));
    } else if (!future) nodes.push(svg("text", { x: cx, y: base - 5, "text-anchor": "middle" }, "–"));
    if (target != null) nodes.push(svg("line", { class: "target", x1: x + 1, x2: x + slot - 1, y1: y(target), y2: y(target) }));
    const label = period === "year" ? bucket.label : period === "week" ? WEEKDAYS[i] : String(Number(bucket.date.slice(8)));
    if (period !== "month" || i % 3 === 0 || i === buckets.length - 1) nodes.push(svg("text", { x: cx, y: H - 7, "text-anchor": "middle" }, label));
    const lines = [period === "year" ? `${bucket.label} ${bucket.date.slice(0, 4)}` : longDate(bucket.date)];
    if (future) lines.push("Future period");
    else if (!bucket.logged) lines.push("Nothing logged");
    else {
      lines.push(`${fmt(kcal)} kcal${period === "year" ? "/logged day" : ""}${target == null ? " · no target" : ` / target ${fmt(target)}`}`);
      if (period === "year") lines.push(`${bucket.logged_days} logged days · ${fmt(bucket.total.kcal)} kcal total`);
      lines.push(...NUTRIENTS.slice(1).map((n) => `${n.label} ${amount(bucket.consumed[n.key], n.unit)}`));
    }
    nodes.push(svg("rect", { class: "hit", x, y: top, width: slot, height: base - top,
      onpointerenter: (e) => showTip(e, lines), onpointermove: (e) => showTip(e, lines), onpointerleave: hideTip,
      onclick: (e) => showTip(e, lines), tabindex: 0, role: "button", "aria-label": lines.join(". "),
      onfocus: (e) => { const r = e.target.getBoundingClientRect(); showTip({ clientX: r.x, clientY: r.y }, lines); }, onblur: hideTip,
      onkeydown: (e) => { if (e.key === "Escape") hideTip(); } }));
  });
  return svg("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${entry.person.name}: ${period === "year" ? "monthly average calories per logged day" : "daily calories"}; dashes mean no log` }, nodes);
}

function delta(value, n) {
  if (value == null) return el("span", {}, "–");
  if (Math.abs(value) < 0.5) return el("span", {}, "same");
  const up = value > 0, good = n.goal ? up : !up;
  return el("span", { class: good ? "delta-down" : "delta-up" }, `${up ? "▲" : "▼"} ${amount(Math.abs(value), n.unit)}`);
}

function periodCard(entry, data) {
  const color = personColor(state.people.find((p) => p.id === entry.person.id));
  const average = entry.all_daily_average, target = entry.logged_days ? entry.average_target : null;
  const coverage = `${entry.all_logged_days}/${entry.elapsed_days} days logged`;
  return card(
    el("div", { class: "person-head" }, el("span", { class: "dot", style: `background:${color}` }), el("h3", {}, entry.person.name)),
    planLine(entry.plan),
    el("div", { class: "legend" }, el("span", {}, "Calories"), el("span", { class: "over-text" }, "Red = over target"), el("span", {}, "Dashed = target · – = no log")),
    periodChart(entry, data.period),
    data.period === "year" ? el("p", { class: "hint" }, "Each bar is a monthly average per logged day; target uses that month's logged plan days.") : null,
    el("div", { class: "stats" },
      el("div", {}, el("strong", {}, entry.all_logged_days ? fmt(average.kcal) : "–"), el("span", {}, "avg kcal / logged day")),
      el("div", {}, el("strong", {}, `${entry.all_logged_days}/${entry.elapsed_days}`), el("span", {}, "days logged")),
      el("div", {}, el("strong", {}, fmt(entry.all_total.kcal)), el("span", {}, "kcal logged to date"))),
    el("div", { class: "table-wrap" }, el("table", { class: "table table-sm" },
      el("thead", {}, el("tr", {}, ["", "Avg/day", "Plan avg*", "vs previous"].map((text) => el("th", {}, text)))),
      el("tbody", {}, NUTRIENTS.map((n) => el("tr", {}, el("td", {}, n.label),
        el("td", {}, entry.all_logged_days ? amount(average[n.key], n.unit) : "–"),
        el("td", {}, target ? amount(target[n.key], n.unit) : "–"),
        el("td", {}, delta(entry.previous_period.change?.[n.key], n))))))),
    el("p", { class: "hint" }, `${coverage}. Missing days are not zero intake. *Plan averages use logged days with a plan; the intake average also includes logs before a plan started.`),
    entry.planned_days_begun ? el("p", { class: "hint" },
      `${fmt(entry.total.kcal)} kcal logged against ${fmt(entry.target_to_date.kcal)} budgeted across ${entry.planned_days_begun} elapsed plan days. ` +
      `${entry.days_over_kcal} logged days over calories; ${entry.days_protein_hit} protein goals hit. ` +
      (entry.unlogged_past_days ? `${entry.unlogged_past_days} past plan days have no logs, so the total is incomplete.` : "")) : el("p", { class: "hint" }, "No elapsed plan days in this period."),
    el("p", { class: "hint" }, `Previous ${data.period}: ${longDate(entry.previous_period.start)} – ${longDate(entry.previous_period.end)} (${entry.previous_period.logged_days} logged days).`));
}

function renderCompare(data) {
  const box = $("track-compare");
  box.hidden = data.people.length < 2;
  box.replaceChildren(el("div", { class: "card-body" }, el("h3", { class: "card-title" }, "Side by side"), el("p", { class: "hint" }, "Average intake per logged day. Each person is compared against their own plan above."),
    el("div", { class: "table-wrap" }, el("table", { class: "table table-sm" },
      el("thead", {}, el("tr", {}, el("th", {}, ""), data.people.map((p) => el("th", {}, p.person.name)))),
      el("tbody", {}, NUTRIENTS.map((n) => el("tr", {}, el("td", {}, n.label), data.people.map((p) => el("td", {}, p.all_logged_days ? amount(p.all_daily_average[n.key], n.unit) : "–")))))))));
}

// ---------- capture ----------
function guessMealType() {
  const h = new Date().getHours();
  return h < 5 ? "supper" : h < 11 ? "breakfast" : h < 15 ? "lunch" : h < 17 ? "snack" : h < 21 ? "dinner" : "supper";
}
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error("Couldn't read this photo. Try a JPEG or another photo.")); img.src = url; });
    const ratio = Math.min(1, 1568 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.naturalWidth * ratio); canvas.height = Math.round(image.naturalHeight * ratio);
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) throw new Error("Could not prepare the photo.");
    return blob;
  } finally { URL.revokeObjectURL(url); }
}
const pad = (n) => String(n).padStart(2, "0");
function localDateTime(date = new Date()) {
  const d = new Date(date); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16);
}
function isoWithOffset(date) {
  const offset = -date.getTimezoneOffset(), abs = Math.abs(offset);
  return `${localDateTime(date)}:${pad(date.getSeconds())}${offset < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
function scaled(entry) { return FattiesAdjustments.scaled(entry, state.estimate.mealScale); }
function currentItems() { return state.estimate.items.filter((entry) => !entry.removed).map(scaled); }

// ---------- outbox: a chosen photo stays on this phone until the server has stored it ----------
const UPLOAD_TIMEOUT_MS = 90000;
const UPLOAD_RETRY_SECONDS = [2, 4, 8, 16, 32, 60];  // then every minute while the app is open
const outbox = {
  db: null,
  open() {
    if (!window.indexedDB) return Promise.resolve(null);
    this.db ||= new Promise((resolve) => {
      const request = indexedDB.open("fatties", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("uploads", { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
    return this.db;
  },
  async run(mode, work) {
    const db = await this.open();
    if (!db) throw new Error("no IndexedDB");
    return new Promise((resolve, reject) => {
      const tx = db.transaction("uploads", mode), request = work(tx.objectStore("uploads"));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  },
  all() { return this.run("readonly", (s) => s.getAll()).catch(() => []); },
  save(u) {
    const { id, personId, photo, mealType, note, capturedAt, status, error } = u;
    return this.run("readwrite", (s) => s.put({ id, personId, photo, mealType, note, capturedAt, status, error }));
  },
  remove(id) { return this.run("readwrite", (s) => s.delete(id)).catch(() => {}); },
};

let draftTimer = null, draftRequest = 0;
async function uploadPhotos(files) {
  const mealType = $("meal-type").value, note = $("note").value.trim(), capturedAt = isoWithOffset(new Date());
  $("note").value = "";
  if (files.length) toast(files.length > 1 ? `Uploading ${files.length} photos` : "Uploading your photo");
  for (const file of files) {
    const upload = { id: crypto.randomUUID(), personId: state.me, mealType, note, capturedAt, status: "uploading", attempts: 0, previewURL: URL.createObjectURL(file) };
    state.uploads.push(upload); renderPending();
    try { upload.photo = await shrinkPhoto(file); }
    catch (error) { upload.status = "rejected"; upload.error = error.message; renderPending(); continue; }
    // Kept before sending, so a closed app or lost signal can't lose the photo.
    try { await outbox.save(upload); } catch (_) { upload.unsaved = true; }
    sendUpload(upload);
  }
}
async function sendUpload(upload) {
  if (upload.sending || !upload.photo || !state.uploads.includes(upload)) return;
  clearTimeout(upload.timer); upload.sending = true; upload.status = "uploading"; upload.error = null; renderPending();
  const form = new FormData();
  form.append("photo", upload.photo, "meal.jpg"); form.append("client_id", upload.id); form.append("captured_at", upload.capturedAt);
  if (upload.mealType) form.append("meal_type", upload.mealType);
  if (upload.note) form.append("note", upload.note);
  try {
    const draft = await api("/api/drafts", { method: "POST", body: form, timeout: UPLOAD_TIMEOUT_MS });
    await outbox.remove(upload.id);
    // Discarded while it was on its way: the server has it now, so discard it there.
    if (!state.uploads.includes(upload)) { if (state.me === upload.personId) api(`/api/drafts/${draft.id}`, { method: "DELETE" }).catch(() => {}); return; }
    state.uploads = state.uploads.filter((u) => u !== upload);
    state.drafts = [...state.drafts.filter((d) => d.id !== draft.id), { ...draft, previewURL: upload.previewURL }];
    renderPending(); scheduleDraftPoll(2000);
  } catch (error) {
    if (!state.uploads.includes(upload)) return;  // logged out (it waits in the outbox) or discarded
    upload.error = error.message;
    if (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500) {
      const wait = UPLOAD_RETRY_SECONDS[Math.min(upload.attempts, UPLOAD_RETRY_SECONDS.length - 1)];
      upload.attempts += 1; upload.status = "waiting";
      upload.timer = setTimeout(() => sendUpload(upload), wait * 1000);
    } else {
      upload.status = "rejected";  // the server refused this photo; retrying the same request won't help
      outbox.save(upload).catch(() => {});
    }
    renderPending();
  } finally { upload.sending = false; }
}
function retryWaitingUploads() {
  for (const upload of state.uploads) if (upload.status === "waiting") { upload.attempts = 0; sendUpload(upload); }
}
async function resumeUploads() {
  for (const saved of await outbox.all()) {
    if (saved.personId !== state.me || state.uploads.some((u) => u.id === saved.id)) continue;
    const upload = { ...saved, attempts: 0, previewURL: URL.createObjectURL(saved.photo) };
    state.uploads.push(upload);
    if (upload.status !== "rejected") sendUpload(upload);
  }
  renderPending();
}
function dropUpload(upload) {
  if (!confirm("Discard this photo? It hasn't been uploaded, so it won't be saved.")) return;
  clearTimeout(upload.timer);
  state.uploads = state.uploads.filter((u) => u !== upload);
  outbox.remove(upload.id);
  URL.revokeObjectURL(upload.previewURL); renderPending();
}

// ---------- pending drafts ----------
async function loadDrafts() {
  if (state.me == null) return;
  clearTimeout(draftTimer);
  const request = ++draftRequest;
  try {
    const [drafts, estimator] = await Promise.all([api("/api/drafts"), api("/api/estimator").catch(() => null)]);
    if (request !== draftRequest || state.me == null) return;
    if (estimator) state.keyRefused = estimator.state === "refused";
    $("key-notice").hidden = !state.keyRefused;
    const before = new Map(state.drafts.map((d) => [d.id, d]));
    state.drafts = drafts.map((d) => ({ ...d, previewURL: before.get(d.id)?.previewURL }));
    const finished = drafts.filter((d) => before.get(d.id)?.status === "analyzing" && d.status !== "analyzing");
    if (finished.length && state.view !== "log") toast(finished.length > 1 ? `${finished.length} estimates are ready to review` : `${finished[0].result?.meal_title || "An estimate"} is ready to review`);
    if (state.estimate?.draftId && !drafts.some((d) => d.id === state.estimate.draftId)) { state.estimate = null; renderEstimate(); }
    renderPending();
  } catch (_) { /* Keep the last list; the next poll or visit tries again. */ }
  if (state.drafts.some((d) => d.status === "analyzing")) scheduleDraftPoll(3000);
  else if (state.keyRefused) scheduleDraftPoll(60000);  // notice when waiting photos are retried after a fix
}
function scheduleDraftPoll(ms) { clearTimeout(draftTimer); draftTimer = setTimeout(loadDrafts, ms); }

const smallButton = (label, onclick, kind = "btn-soft") => el("button", { type: "button", class: `btn btn-sm ${kind}`, onclick }, label);
function pendingRow({ thumb, title, meta, status, error, actions, current, busy }) {
  return el("li", { class: `list-row pending-row${current ? " current" : ""}`, "data-status": status },
    thumb ? el("img", { class: "thumb", src: thumb, alt: "" }) : el("span", { class: "thumb" }),
    el("div", { class: "pending-text list-col-grow" },
      el("strong", {}, title),
      el("span", { class: error ? "error-text" : "meta" }, busy ? el("span", { class: "loading loading-spinner loading-xs", "aria-hidden": "true" }) : null, error || meta)),
    el("div", { class: "pending-actions" }, actions));
}
function draftTime(draft) { return new Date(draft.captured_at || draft.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }
function uploadRow(u) {
  const discard = smallButton("Discard", () => dropUpload(u), "btn-ghost");
  if (u.status === "uploading") return pendingRow({ thumb: u.previewURL, status: u.status, title: "Uploading…", meta: u.mealType, busy: true });
  if (u.status === "waiting") {
    const why = navigator.onLine === false ? "Offline" : u.error;
    return pendingRow({ thumb: u.previewURL, status: u.status, title: "Waiting to upload", busy: true,
      meta: `${why} · kept on this phone, trying again`, actions: [smallButton("Retry now", () => { u.attempts = 0; sendUpload(u); }), discard] });
  }
  return pendingRow({ thumb: u.previewURL, status: u.status, title: "Couldn't upload", error: u.error,
    actions: u.photo ? [smallButton("Retry", () => sendUpload(u)), discard] : [discard] });
}
function draftRow(d) {
  const thumb = d.previewURL || `/api/drafts/${d.id}/photo?thumbnail=true`;
  const meta = [d.meal_type, draftTime(d)].filter(Boolean).join(" · ");
  if (d.status === "analyzing") return pendingRow({ thumb, status: d.status, title: "Estimating…", meta, busy: true });
  if (d.status === "failed") return pendingRow({ thumb, status: d.status, title: "Couldn't estimate", error: d.error,
    actions: [smallButton("Retry", () => retryDraft(d)), smallButton("Discard", () => discardDraft(d), "btn-ghost")] });
  const result = d.result || {}, current = state.estimate?.draftId === d.id;
  return pendingRow({ thumb, status: d.status, title: result.is_food ? result.meal_title : "Not a meal", current,
    meta: [result.is_food ? `${fmt(result.totals?.kcal || 0)} kcal` : "No food found", meta].join(" · "),
    actions: [smallButton(current ? "Reviewing" : "Review", () => reviewDraft(d), current ? "btn-ghost" : "btn-primary")] });
}
function renderPending() {
  const rows = [...state.uploads.map(uploadRow), ...[...state.drafts].reverse().map(draftRow)];
  $("pending").hidden = !rows.length;
  $("pending-count").textContent = rows.length;
  $("pending-list").replaceChildren(...rows);
  const ready = state.drafts.filter((d) => d.status === "ready").length;
  $("log-badge").textContent = ready || ""; $("log-badge").hidden = !ready;
  $("log-badge").setAttribute("aria-label", `${ready} ready to review`);
}
async function retryDraft(draft) {
  try { const updated = await api(`/api/drafts/${draft.id}/retry`, { method: "POST" }); Object.assign(draft, updated); renderPending(); scheduleDraftPoll(2000); }
  catch (error) { toast(error.message); loadDrafts(); }
}
async function discardDraft(draft) {
  if (!confirm("Discard this photo? It won't be saved.")) return;
  try {
    await api(`/api/drafts/${draft.id}`, { method: "DELETE" });
    state.drafts = state.drafts.filter((d) => d.id !== draft.id);
    if (state.estimate?.draftId === draft.id) { state.estimate = null; renderEstimate(); }
    renderPending();
  } catch (error) { toast(error.message); loadDrafts(); }
}
function reviewDraft(draft) {
  const result = draft.result;
  state.estimate = { ...result, draftId: draft.id, mealScale: 1, requestId: crypto.randomUUID(),
    meal_type: draft.meal_type || guessMealType(), note: draft.note || "", eaten_at: localDateTime(draft.captured_at || draft.created_at),
    items: (result.items || []).map(FattiesAdjustments.create) };
  renderEstimate(); renderPending();
  $("estimate").scrollIntoView({ behavior: "smooth", block: "start" });
}
function setupLog() {
  $("meal-type").replaceChildren(...state.config.meal_types.map((type) => el("option", { value: type }, type)));
  $("meal-type").value = guessMealType();
  // No capture attribute, so iPhone offers Take Photo, Photo Library and Choose File.
  $("photo-input").addEventListener("change", (e) => {
    const files = [...e.target.files]; e.target.value = "";
    uploadPhotos(files);
  });
  window.addEventListener("online", retryWaitingUploads);
}

// ---------- review ----------
function sliderRow(label, range, value) {
  return el("div", { class: "slider-row" }, el("label", { for: range.id }, label), range, value);
}
function labelled(kind, text, control) {
  return el("label", { class: `${kind} field-input` }, el("span", { class: "label" }, text), control);
}
function portionControl(id, label, value, apply, color) {
  const output = el("output", { for: id }, `×${value.toFixed(2)}`);
  const range = el("input", { id, class: `range range-sm ${color}`, type: "range", min: 0.5, max: 2, step: 0.05, value, "aria-label": label,
    oninput: (e) => { apply(Number(e.target.value)); updateEstimate(); } });
  return { range, output };
}
function syncPortion(control, value, removed = false) {
  control.range.value = value; control.range.disabled = removed;
  control.output.textContent = `×${value.toFixed(2)}`;
  control.range.setAttribute("aria-valuetext", `${Math.round(value * 100)} percent of estimated portion`);
}
const CONFIDENCE_BADGE = { high: "badge-success", medium: "badge-warning", low: "badge-error" };
function renderEstimate() {
  const est = state.estimate;
  if (!est) return $("estimate").replaceChildren();
  const discard = el("button", { type: "button", class: "btn btn-ghost btn-lg", onclick: () => { const draft = state.drafts.find((d) => d.id === est.draftId); if (draft) discardDraft(draft); } }, "Discard");
  if (!est.is_food) return $("estimate").replaceChildren(card(el("h3", { class: "card-title" }, "No food found"), el("p", { class: "hint" }, est.description), discard));
  const me = state.people.find((p) => p.id === state.me);
  const title = el("input", { class: "input input-ghost meal-name", value: est.meal_title, maxlength: 200, "aria-label": "Meal name", oninput: (e) => { est.meal_title = e.target.value; } });
  const mealType = el("select", { "aria-label": "Meal", onchange: (e) => { est.meal_type = e.target.value; } },
    state.config.meal_types.map((type) => el("option", { value: type, selected: type === est.meal_type }, type)));
  const when = el("input", { type: "datetime-local", value: est.eaten_at, "aria-label": "Eaten at", onchange: (e) => { est.eaten_at = e.target.value; } });
  const note = el("input", { value: est.note, maxlength: 500, placeholder: "optional", "aria-label": "Note", oninput: (e) => { est.note = e.target.value; } });
  est.totalNodes = NUTRIENTS.map(() => el("strong"));
  est.dailyKcal = me?.plan?.targets?.kcal || null;
  est.ring = el("div", { class: "radial-progress", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100 }, el("span", {}, est.totalNodes[0], el("small", {}, "kcal")));
  est.portionUI = portionControl("meal-portion", "Whole meal portion", est.mealScale, (value) => { est.mealScale = value; }, "range-primary");
  est.saveButton = el("button", { class: "btn btn-primary btn-lg", onclick: saveMeal }, `Save for ${me?.name || "me"}`);
  const notes = [...(est.assumptions || []), ...(est.warnings || [])];
  est.panel = el("fieldset", { class: "card panel review" }, el("div", { class: "card-body" },
    el("div", { class: "review-head" }, el("img", { class: "thumb large", src: `/api/drafts/${est.draftId}/photo?thumbnail=true`, alt: "" }), title),
    el("div", { class: "totals-strip", "aria-live": "polite" }, est.ring,
      el("div", { class: "totals" }, NUTRIENTS.slice(1).map((n, i) => el("div", {}, est.totalNodes[i + 1], el("span", {}, n.short))))),
    sliderRow("Whole meal", est.portionUI.range, est.portionUI.output),
    el("div", { class: "items" }, est.items.map(itemRow)),
    el("div", { class: "review-fields" }, el("label", { class: "select field-input" }, mealType), el("label", { class: "input field-input" }, when),
      labelled("input", "Note", note)),
    el("details", { class: "collapse collapse-plus about" },
      el("summary", { class: "collapse-title" }, "About this estimate",
        el("span", { class: `badge badge-sm badge-soft ${CONFIDENCE_BADGE[est.overall_confidence] || ""}` }, `${est.overall_confidence} confidence`)),
      el("div", { class: "collapse-content" }, el("p", {}, est.description), notes.length ? el("ul", {}, notes.map((n) => el("li", {}, n))) : null,
        el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => { est.mealScale = 1; est.items.forEach(FattiesAdjustments.reset); updateEstimate(); } }, "Reset everything to the estimate"))),
    el("div", { class: "review-actions" }, est.saveButton, discard)));
  $("estimate").replaceChildren(est.panel);
  updateEstimate();
}
function webHost(text) {
  try { const url = new URL(text); return /^https?:$/.test(url.protocol) ? url.hostname : null; } catch { return null; }
}
function itemRow(entry) {
  const index = state.estimate.items.indexOf(entry);
  const ui = { macros: {} }; entry.ui = ui;
  ui.energy = el("span", { class: "kcal" }); ui.summary = el("span", { class: "item-macros" });
  ui.description = el("p", { class: "portion-text" });
  ui.portion = portionControl(`portion-${index}`, `${entry.base.name} portion`, entry.scale, (value) => { entry.scale = value; }, "range-secondary");
  const rows = NUTRIENTS.slice(1).map((n) => {
    const id = `macro-${index}-${n.key}`;
    const update = (e) => {
      if (e.target.value === "") return;
      FattiesAdjustments.setMacro(entry, n.key, Number(e.target.value), state.estimate.mealScale);
      e.target.value = scaled(entry)[n.key]; updateEstimate();
    };
    const range = el("input", { id, class: "range range-xs", type: "range", min: 0, max: Math.max(100, entry.base[n.key] * 4), step: 0.1,
      "aria-label": `${entry.base.name} ${n.label} grams`, oninput: update });
    const number = el("input", { type: "number", min: 0, max: 10000, step: 0.1, inputmode: "decimal",
      "aria-label": `${entry.base.name} ${n.label} exact grams`, onchange: update });
    ui.macros[n.key] = { range, number };
    return sliderRow(n.label, range, el("label", { class: "input grams" }, number, "g"));
  });
  ui.remove = el("button", { type: "button", class: "btn btn-ghost btn-sm danger", onclick: () => { entry.removed = !entry.removed; updateEstimate(); } }, "Remove");
  // Numbers from a label, the maker's own data or SG FoodID say where they came from.
  const source = entry.base.source || "";
  const foodid = /^SG FoodID\b/i.test(source);
  const sourceText = !source ? null : foodid
    ? el("p", { class: "source-text" }, `HPB's ${source.replace(/^SG FoodID\s*:?\s*/i, "SG FoodID: ")}, scaled to the portion`)
    : el("p", { class: "source-text" }, "Nutrition from ",
      webHost(source) ? el("a", { class: "link", href: source, target: "_blank", rel: "noopener noreferrer" }, webHost(source)) : source);
  const badge = !source ? null : foodid
    ? el("span", { class: "badge badge-xs badge-soft badge-info published" }, "SG FoodID")
    : el("span", { class: "badge badge-xs badge-soft badge-success published" }, "published");
  ui.node = el("details", { class: "item collapse collapse-arrow" },
    el("summary", { class: "collapse-title" }, el("span", { class: "item-title" }, el("span", { class: "name-row" }, el("span", { class: "name" }, entry.base.name),
      badge), ui.summary), ui.energy),
    el("div", { class: "collapse-content" }, ui.description, sourceText, sliderRow("Portion", ui.portion.range, ui.portion.output), rows,
      el("div", { class: "item-actions" }, ui.remove,
        el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => { FattiesAdjustments.reset(entry); updateEstimate(); } }, "Reset"))));
  return ui.node;
}
function updateEstimate() {
  const est = state.estimate; if (!est?.is_food) return;
  est.panel.disabled = !!est.saving;
  syncPortion(est.portionUI, est.mealScale);
  for (const entry of est.items) {
    const item = scaled(entry), ui = entry.ui;
    ui.energy.textContent = entry.removed ? "removed" : `${fmt(item.kcal)} kcal`; ui.node.classList.toggle("removed", entry.removed);
    ui.description.textContent = `${item.portion} · about ${fmt(item.estimated_weight_g)}g`;
    ui.summary.textContent = `C ${fmt(item.carbs_g)} · P ${fmt(item.protein_g)} · F ${fmt(item.fat_g)} · S ${fmt(item.sugar_g)}`;
    syncPortion(ui.portion, entry.scale, entry.removed); ui.remove.textContent = entry.removed ? "Undo removal" : "Remove";
    for (const n of NUTRIENTS.slice(1)) {
      const { range, number } = ui.macros[n.key];
      range.max = Math.max(Number(range.max), item[n.key]); range.value = item[n.key]; range.disabled = entry.removed;
      range.setAttribute("aria-valuetext", `${item[n.key]} grams`);
      if (document.activeElement !== number) number.value = item[n.key];
      number.disabled = entry.removed;
    }
  }
  const items = currentItems();
  const totals = Object.fromEntries(NUTRIENTS.map((n) => [n.key, items.reduce((sum, item) => sum + item[n.key], 0)]));
  NUTRIENTS.forEach((n, i) => { est.totalNodes[i].textContent = i === 0 ? fmt(totals.kcal) : amount(totals[n.key], n.unit); });
  const share = est.dailyKcal ? Math.round((totals.kcal / est.dailyKcal) * 100) : 0;
  est.ring.style.setProperty("--value", Math.min(100, share));
  est.ring.classList.toggle("over", share > 100);
  est.ring.setAttribute("aria-valuenow", Math.min(100, share));
  est.ring.setAttribute("aria-label", est.dailyKcal ? `${fmt(totals.kcal)} kcal, ${share}% of your ${fmt(est.dailyKcal)} kcal day` : `${fmt(totals.kcal)} kcal`);
  est.saveButton.disabled = !items.length || !!est.saving;
}
async function saveMeal() {
  const est = state.estimate; if (!est || est.saving) return;
  const payload = { person_id: state.me, request_id: est.requestId, draft_id: est.draftId, eaten_at: est.eaten_at || localDateTime(),
    meal_type: est.meal_type, title: est.meal_title || "Meal", note: est.note.trim() || null,
    items: est.items.filter((entry) => !entry.removed).map((entry) => FattiesAdjustments.scaled(entry, est.mealScale)), model: est.model };
  est.saving = true; updateEstimate();
  try {
    await api("/api/meals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    if (state.estimate !== est) return;
    const draft = state.drafts.find((d) => d.id === est.draftId);
    if (draft?.previewURL) URL.revokeObjectURL(draft.previewURL);
    state.drafts = state.drafts.filter((d) => d.id !== est.draftId);
    state.estimate = null; renderEstimate(); renderPending(); toast("Saved");
    // Stay on Log while other photos are waiting; otherwise show today's progress.
    if (!state.drafts.length && !state.uploads.length) { state.day = state.config.today; state.period = "day"; show("track"); }
  } catch (error) { toast(`Not saved: ${error.message}`); }
  finally { if (state.estimate === est) { est.saving = false; updateEstimate(); } }
}

// ---------- widget setup ----------
async function loadWidget() {
  try {
    const data = await api("/api/widget/credentials");
    $("widget-status").textContent = data.connections.length ? `${data.connections.length} active connection(s). Next expiry: ${new Date(data.connections[0].expires_at * 1000).toLocaleDateString()}.` : "No widgets connected yet.";
  } catch (error) { $("widget-status").textContent = error.message; }
}
function setupWidget() {
  $("widget-connect").addEventListener("click", async () => {
    $("widget-connect").disabled = true;
    $("widget-status").textContent = "Creating a connection…";
    try {
      const code = await api("/api/widget/credentials", { method: "POST" });
      $("widget-code").value = JSON.stringify(code); $("widget-code-box").hidden = false;
      $("widget-copy-status").textContent = `Connection for ${code.account_name}, showing ${code.partner_name}. Copy it now, then run the Fatties script in Scriptable.`;
      $("widget-status").textContent = "";
      $("widget-code-box").scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (error) { $("widget-status").textContent = error.message; }
    finally { $("widget-connect").disabled = false; }
  });
  $("widget-copy").addEventListener("click", async () => {
    const field = $("widget-code");
    let copied = false;
    try { await navigator.clipboard.writeText(field.value); copied = true; }
    catch (_) {
      // Some iOS web views refuse the clipboard API; a selected textarea can still be copied.
      field.focus(); field.setSelectionRange(0, field.value.length);
      try { copied = document.execCommand("copy"); } catch (_) { copied = false; }
    }
    $("widget-copy-status").textContent = copied
      ? "Copied. Open Scriptable, run Fatties and paste the code."
      : "Couldn't copy automatically. Touch and hold the code, choose Select All, then Copy.";
    if (copied) toast("Connection code copied");
  });
  $("widget-disconnect").addEventListener("click", async () => {
    if (!confirm("Disconnect all widgets for your account?")) return;
    try {
      await api("/api/widget/credentials", { method: "DELETE" }); $("widget-code").value = ""; $("widget-code-box").hidden = true;
      $("widget-status").textContent = "Disconnected. Widgets clear saved content on their next successful connection to Fatties.";
    } catch (error) { $("widget-status").textContent = error.message; }
  });
}

// ---------- navigation and login ----------
function show(view) {
  state.view = view;
  if (view !== "meal") { store("fatties.view", view); history.replaceState(null, "", location.pathname); }
  if (view !== "widget") { $("widget-code").value = ""; $("widget-code-box").hidden = true; }
  hideTip();
  for (const tab of document.querySelectorAll(".tabs button")) {
    tab.setAttribute("aria-selected", String(tab.dataset.view === view));
    tab.classList.toggle("dock-active", tab.dataset.view === view || (view === "meal" && tab.dataset.view === "track"));
  }
  for (const section of document.querySelectorAll(".view")) section.hidden = section.id !== `view-${view}`;
  const load = { log: loadDrafts, track: loadTrack, targets: loadTargets, widget: loadWidget }[view];
  if (load) Promise.resolve().then(load).catch((error) => toast(error.message));
}
function showLogin(detail) {
  ++trackRequest; ++draftRequest; clearTimeout(draftTimer);
  for (const upload of state.uploads) clearTimeout(upload.timer);  // they wait in the outbox for the next login
  for (const item of [...state.uploads, ...state.drafts]) if (item.previewURL) URL.revokeObjectURL(item.previewURL);
  state.me = null; state.people = []; state.estimate = null; state.drafts = []; state.uploads = [];
  for (const id of ["track-people", "track-compare", "target-people", "estimate", "meal-detail", "pending-list"]) $(id).replaceChildren();
  $("pending").hidden = true; $("log-badge").hidden = true; $("key-notice").hidden = true; state.keyRefused = false;
  $("widget-code").value = ""; $("widget-code-box").hidden = true;
  hideTip(); $("who").hidden = true; document.querySelector(".tabs").hidden = true; $("pending-count").textContent = "";
  for (const section of document.querySelectorAll(".view")) section.hidden = section.id !== "view-login";
  $("login-status").textContent = detail?.passwords_set === false ? "No passwords are set. Set your account passwords on the server first." : "";
  $("login-name").focus();
}
function setupLogin() {
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault(); const button = e.target.querySelector("button"); button.disabled = true;
    try { await api("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: $("login-name").value, password: $("login-password").value }) }); location.reload(); }
    catch (error) { $("login-status").textContent = error.message; }
    finally { button.disabled = false; }
  });
  $("logout").addEventListener("click", async () => {
    try { await api("/api/logout", { method: "POST" }); location.reload(); }
    catch (error) { toast(`Could not log out: ${error.message}`); }
  });
}
async function init() {
  setupLogin();
  let session;
  try { session = await api("/api/session"); } catch (error) { if (error.status === 401) return; throw error; }
  state.config = await api("/api/config"); state.people = await api("/api/people"); state.me = session.person.id;
  state.day = state.config.today; state.period = ["day", "week", "month", "year"].includes(store("fatties.period")) ? store("fatties.period") : "day";
  $("signed-in-as").textContent = `Logged in as ${session.person.name}.`; document.querySelector(".tabs").hidden = false;
  renderWho(); setupLog(); setupWidget(); loadDrafts(); resumeUploads();
  for (const tab of document.querySelectorAll(".tabs button")) tab.addEventListener("click", () => show(tab.dataset.view));
  $("track-period").addEventListener("change", (e) => { state.period = e.target.value; store("fatties.period", state.period); loadTrack(); });
  $("track-date").addEventListener("change", (e) => { if (e.target.value && e.target.validity.valid) { state.day = e.target.value; loadTrack(); } });
  for (const [id, step] of [["track-prev", -1], ["track-next", 1]]) $(id).addEventListener("click", () => {
    const next = periodDate(state.day, state.period, step);
    if (next < "1900-01-01" || next > "2100-12-31") return;
    state.day = next; loadTrack();
  });
  $("track-today").addEventListener("click", () => { state.day = state.config.today; loadTrack(); });
  $("meal-back").addEventListener("click", () => show("track"));
  const meal = new URLSearchParams(location.search).get("meal");
  if (meal && /^\d+$/.test(meal)) await openMeal(Number(meal));
  else {
    const view = store("fatties.view"); show(["log", "track", "targets", "widget"].includes(view) ? view : ["day", "week"].includes(view) ? "track" : "log");
  }
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden || state.me == null) return;
    loadDrafts(); retryWaitingUploads();
    try { const config = await api("/api/config"); if (state.day === state.config.today) state.day = config.today; state.config = config; if (state.view === "track") loadTrack(); }
    catch (_) { /* The existing page remains useful while offline. */ }
  });
}
init().catch((error) => toast(`Could not start: ${error.message}`));
