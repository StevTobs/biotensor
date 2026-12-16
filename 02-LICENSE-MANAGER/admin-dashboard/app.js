/* BIOTENSOR License Admin (BT-03.01.37–47).
 * No framework, no build step, no inline script (CSP script-src 'self').
 * All server data is written with textContent (never as HTML), so customer-supplied names cannot run script.
 * The session is an HttpOnly cookie; the CSRF token is kept in sessionStorage and sent on every change.
 */
"use strict";

const API = "/v1/admin";
const state = { csrf: sessionStorage.getItem("bt_csrf") || "", roles: [], pages: {} };

// ------------------------------------------------------------------ helpers

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const $ = (sel) => document.querySelector(sel);
const fmtDate = (s) => (s ? new Date(s).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" }) : "—");
const can = (...roles) => roles.some((r) => state.roles.includes(r));

const STATUS_BADGE = { active: "success", not_started: "info", expired: "warning", suspended: "warning",
  revoked: "danger", ended: "neutral", locked: "danger", closed: "neutral", deleted: "neutral",
  draft: "info", published: "success", withdrawn: "danger",
  open: "warning", pending_customer: "info", resolved: "success", urgent: "danger", high: "warning" };
function badge(status) {
  return el("span", { class: `bt-badge bt-badge--${STATUS_BADGE[status] || "neutral"}` }, status);
}

class ApiError extends Error {
  constructor(status, body) {
    super((body && (body.detail || body.title)) || `HTTP ${status}`);
    this.status = status;
    this.code = body && body.code;
  }
}

const NETWORK_ERROR = "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง";

async function api(method, path, body, extraHeaders = {}) {
  const headers = { Accept: "application/json", ...extraHeaders };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["X-CSRF-Token"] = state.csrf;
  let res;
  try {
    res = await fetch(API + path, { method, headers, credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, { detail: NETWORK_ERROR });  // offline, DNS, connection reset
  }
  if (res.status === 401 && path !== "/session") { showLogin("หมดเวลาเข้าใช้งาน กรุณาเข้าสู่ระบบอีกครั้ง"); throw new ApiError(401, null); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

function flash(message, kind = "success") {
  const box = $("#flash");
  box.replaceChildren(el("div", { class: `bt-alert bt-alert--${kind}` }, message));
  setTimeout(() => { if (box.firstChild && box.firstChild.textContent === message) box.replaceChildren(); }, 6000);
}

function table(columns, rows, onRowClick, emptyText = "ไม่พบข้อมูล") {
  if (!rows.length) return el("div", { class: "bt-empty" }, emptyText);
  const head = el("tr", {}, columns.map((c) => el("th", { scope: "col" }, c.label)));
  const body = rows.map((row) => el("tr", { dataset: onRowClick ? { clickable: "1" } : {},
    tabindex: onRowClick ? "0" : null,
    onclick: onRowClick ? () => onRowClick(row) : null,
    onkeydown: onRowClick ? (e) => { if (e.key === "Enter") onRowClick(row); } : null },
  columns.map((c) => el("td", { class: c.num ? "bt-num" : null }, c.render ? c.render(row) : row[c.key] ?? "—"))));
  return el("div", { class: "table-wrap" }, el("table", { class: "bt-table" }, el("thead", {}, head), el("tbody", {}, body)));
}

function pager(name, total, reload) {
  const p = state.pages[name] || { offset: 0, limit: 50 };
  const prev = el("button", { class: "bt-btn bt-btn--ghost bt-btn--sm", type: "button", disabled: p.offset === 0,
    onclick: () => { p.offset = Math.max(0, p.offset - p.limit); reload(); } }, "ก่อนหน้า");
  const next = el("button", { class: "bt-btn bt-btn--ghost bt-btn--sm", type: "button",
    disabled: p.offset + p.limit >= total, onclick: () => { p.offset += p.limit; reload(); } }, "ถัดไป");
  const from = total ? p.offset + 1 : 0;
  return el("div", { class: "pager" }, prev, el("span", { class: "bt-caption" },
    `${from}–${Math.min(total, p.offset + p.limit)} จาก ${total}`), next);
}

function formParams(form, name) {
  const p = state.pages[name] || (state.pages[name] = { offset: 0, limit: 50 });
  const params = new URLSearchParams();
  for (const [k, v] of new FormData(form)) if (String(v).trim()) params.set(k, String(v).trim());
  params.set("limit", p.limit);
  params.set("offset", p.offset);
  return params;
}

/* Modal form. fields: [{name, label, type, value, required, options}] -> resolves with values or null. */
function ask(title, fields, okLabel = "ยืนยัน", danger = false) {
  const dlg = $("#dialog");
  $("#dialog-title").textContent = title;
  $("#dialog-error").textContent = "";
  const ok = $("#dialog-ok");
  ok.textContent = okLabel;
  ok.className = `bt-btn ${danger ? "bt-btn--danger" : "bt-btn--primary"}`;
  $("#dialog-body").replaceChildren(...fields.map((f) => {
    const id = `dlg-${f.name}`;
    const input = f.options
      ? el("select", { class: "bt-input", id, name: f.name }, f.options.map((o) => el("option", { value: o, selected: o === f.value }, o)))
      : f.type === "textarea"
        ? el("textarea", { class: "bt-input", id, name: f.name, required: f.required, maxlength: f.maxlength || 500,
          rows: f.rows }, f.value ?? "")
        : el("input", { class: "bt-input", id, name: f.name, type: f.type || "text", value: f.value ?? "",
          required: f.required, min: f.min, max: f.max, maxlength: f.maxlength });
    return el("div", { class: "bt-field" }, el("label", { class: "bt-label", for: id }, f.label), input,
      f.help ? el("p", { class: "bt-help" }, f.help) : null);
  }));
  return new Promise((resolve) => {
    dlg.addEventListener("close", function onClose() {
      dlg.removeEventListener("close", onClose);
      if (dlg.returnValue !== "ok") return resolve(null);
      const values = {};
      for (const f of fields) values[f.name] = $(`#dlg-${f.name}`).value.trim();
      resolve(values);
    });
    dlg.showModal();
  });
}

/* Thai text for an error; the BT code stays visible for support. */
function errorText(e) {
  if (!e || e.status === 0 || !e.status) return NETWORK_ERROR;
  const thai = { 403: "บทบาทของคุณไม่มีสิทธิ์ทำรายการนี้", 404: "ไม่พบข้อมูล อาจถูกลบไปแล้ว",
    409: "ข้อมูลถูกเปลี่ยนโดยผู้อื่นหรืออยู่ในสถานะที่แก้ไม่ได้ กรุณาโหลดใหม่", 429: "ทำรายการถี่เกินไป กรุณารอสักครู่" };
  const base = e.status >= 500 ? "เซิร์ฟเวอร์ขัดข้อง กรุณาลองใหม่อีกครั้ง" : thai[e.status] || "ข้อมูลไม่ถูกต้อง";
  return `${base}${e.code ? ` (${e.code}: ${e.message})` : ""}`;
}

async function run(action, successMessage) {
  try {
    const result = await action();
    if (successMessage) flash(successMessage);
    return result;
  } catch (e) {
    if (e.status !== 401) flash(errorText(e), "danger");
    return undefined;
  }
}

/* Loading / error placeholder inside a result area, so a failed load never leaves stale or blank content. */
function loading(target) {
  target.replaceChildren(el("div", { class: "bt-empty", role: "status" }, "กำลังโหลด…"));
}
function loadFailed(target, e, retry) {
  if (e.status === 401) return;
  target.replaceChildren(el("div", { class: "bt-alert bt-alert--danger", role: "alert" }, errorText(e), " ",
    el("button", { class: "bt-btn bt-btn--ghost bt-btn--sm", type: "button", onclick: retry }, "ลองอีกครั้ง")));
}

// ------------------------------------------------------------------ session

function showLogin(message = "") {
  sessionStorage.removeItem("bt_csrf");
  state.csrf = "";
  $("#app-view").hidden = true;
  $("#login-view").hidden = false;
  $("#login-error").textContent = message;
}

function showApp(me) {
  state.roles = me.roles;
  $("#who").textContent = `${me.email} · ${me.roles.join(", ")}`;
  document.querySelectorAll("[data-roles]").forEach((n) => { n.hidden = !can(...n.dataset.roles.split(" ")); });
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  show("overview");
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const res = await api("POST", "/session", { email: f.get("email"), password: f.get("password"), totp: f.get("totp") });
    state.csrf = res.csrf_token;
    sessionStorage.setItem("bt_csrf", res.csrf_token);
    e.target.reset();
    showApp(res);
  } catch (err) {
    $("#login-error").textContent = err.status === 429 ? "ลองหลายครั้งเกินไป กรุณารอสักครู่" : "อีเมล รหัสผ่าน หรือรหัส 6 หลักไม่ถูกต้อง";
  }
});

$("#logout").addEventListener("click", async () => {
  await run(() => api("DELETE", "/session"));
  showLogin();
});

// ------------------------------------------------------------------ navigation

const loaders = {};
function show(view) {
  document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.view === view)));
  document.querySelectorAll("[data-section]").forEach((s) => { s.hidden = s.dataset.section !== view; });
  if (loaders[view]) loaders[view]();
}
document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => show(b.dataset.view)));
document.querySelectorAll("form[data-search]").forEach((form) => form.addEventListener("submit", (e) => {
  e.preventDefault();
  (state.pages[form.dataset.search] || (state.pages[form.dataset.search] = { limit: 50 })).offset = 0;
  loaders[form.dataset.search]();
}));

// ------------------------------------------------------------------ overview

loaders.overview = async () => {
  const s = await run(() => api("GET", "/stats"));
  if (!s) return;
  const rate = s.trial_conversion_rate === null ? "—" : `${(s.trial_conversion_rate * 100).toFixed(1)}%`;
  const cards = [
    ["ลูกค้า (องค์กร)", s.customers], ["ผู้ใช้", s.users], ["Trial ทั้งหมด", s.trials_total],
    ["Trial ที่ใช้งานอยู่", s.trials_active], ["Trial → ซื้อ", `${s.trial_conversions} (${rate})`],
    ["License หมดอายุใน 30 วัน", s.expiring_30d], ["เครื่องที่ Activate อยู่", s.active_activations],
    ["ดาวน์โหลด 30 วัน", s.downloads_30d],
    ...Object.entries(s.licenses_by_status).map(([k, v]) => [`License: ${k}`, v]),
  ];
  $("#stats").replaceChildren(...cards.map(([label, value]) => el("div", { class: "bt-card stat" },
    el("div", { class: "bt-caption" }, label), el("div", { class: "stat__value" }, value))));
};

// ------------------------------------------------------------------ customers

/* BT-06.01.01 customer management: list with filters, detail, edit (name + internal note), CSV. */

const ROLE_TH = { org_owner: "เจ้าของ", org_admin: "ผู้ดูแล", org_member: "สมาชิก" };
const CLOSED_TH = { closed: "บัญชีปิดแล้ว", deleted: "บัญชีถูกลบข้อมูลแล้ว" };

function memberText(m) {
  if (CLOSED_TH[m.status]) return `${CLOSED_TH[m.status]} (${ROLE_TH[m.role] || m.role})`;
  const contact = [m.email, m.phone, m.line_id ? `LINE ${m.line_id}` : null].filter(Boolean).join(" · ");
  return `${contact} (${ROLE_TH[m.role] || m.role}${m.verified ? "" : ", ยังไม่ยืนยันอีเมล"}${m.status === "locked" ? ", ถูกล็อก" : ""})`;
}

function customerFilters() {
  const params = new URLSearchParams();
  for (const [k, v] of new FormData($("#customers-form"))) if (String(v).trim()) params.set(k, String(v).trim());
  return params;
}

loaders.customers = async () => {
  const form = $("#customers-form");
  const box = $("#customers-table");
  const csv = $("#customers-csv");
  const filters = customerFilters();
  csv.href = `${API}/reports/customers.csv${filters.toString() ? `?${filters}` : ""}`;
  const from = form.elements.created_from.value;
  const to = form.elements.created_to.value;
  if (from && to && from > to) {
    box.replaceChildren(el("div", { class: "bt-alert bt-alert--warning", role: "alert" }, "วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด"));
    return;
  }
  loading(box);
  let data;
  try {
    data = await api("GET", `/customers?${formParams(form, "customers")}`);
  } catch (e) {
    loadFailed(box, e, loaders.customers);
    return;
  }
  box.replaceChildren(table([
    { label: "องค์กร", render: (r) => el("span", {}, r.name, r.read_only ? el("span", { class: "bt-badge bt-badge--neutral" }, "อ่านอย่างเดียว") : null) },
    { label: "สมาชิก", render: (r) => r.members.map(memberText).join(", ") || "—" },
    { label: "License", key: "licenses", num: true },
    { label: "สมัครเมื่อ", render: (r) => fmtDate(r.created_at) },
    { label: "", render: (r) => el("span", { class: "actions" },
      el("button", { class: "bt-btn bt-btn--ghost bt-btn--sm", type: "button",
        onclick: (e) => { e.stopPropagation(); openLicensesFor(r); } }, "ดู License"),
      can("bt_admin", "bt_sales") && !r.read_only ? el("button", { class: "bt-btn bt-btn--secondary bt-btn--sm", type: "button",
        onclick: (e) => { e.stopPropagation(); issueLicense(r); } }, "ออก License") : null,
      can("bt_admin", "bt_sales") && !r.read_only ? el("button", { class: "bt-btn bt-btn--ghost bt-btn--sm", type: "button",
        onclick: (e) => { e.stopPropagation(); issueEducation(r); } }, "ออก License Education") : null) },
  ], data.items, (r) => openCustomer(r.organization_id), "ไม่พบลูกค้าตามเงื่อนไขที่เลือก"),
  pager("customers", data.total, loaders.customers));
};

async function openCustomer(id) {
  const box = $("#customer-detail");
  box.hidden = false;
  loading(box);
  let d;
  try {
    d = await api("GET", `/customers/${encodeURIComponent(id)}`);
  } catch (e) {
    loadFailed(box, e, () => openCustomer(id));
    return;
  }
  const canEdit = can("bt_admin", "bt_sales") && !d.read_only;
  const lic = d.licenses;
  const rows = [
    ["องค์กร", d.name], ["Organization ID", el("span", { class: "bt-mono" }, d.organization_id)],
    ["สมัครเมื่อ", fmtDate(d.created_at)], ["แก้ไขล่าสุด", fmtDate(d.updated_at)],
    ["บันทึกภายใน (ทีมขาย)", el("span", { class: "notes" }, d.notes || "—")],
    ["License", `${lic.total} รายการ${Object.keys(lic.by_status).length ? " · " + Object.entries(lic.by_status).map(([k, v]) => `${k} ${v}`).join(", ") : ""}`],
    ["หมดอายุถัดไป", fmtDate(lic.next_expiry)],
    ["เครื่องที่ Activate อยู่", d.activations.active], ["ดาวน์โหลด 30 วัน", d.downloads.last_30d],
  ];
  const actions = [];
  if (canEdit) actions.push(btn("แก้ไขข้อมูลลูกค้า", () => editCustomer(d)));
  if (can("bt_admin", "bt_sales")) actions.push(btn("เพิ่มสมาชิก", () => addMember(d), "secondary"));
  actions.push(btn("ดู License ทั้งหมด", () => openLicensesFor(d), "ghost"));
  box.replaceChildren(
    el("h2", { class: "bt-h3" }, "รายละเอียดลูกค้า"),
    ...(d.read_only ? [el("div", { class: "bt-alert bt-alert--warning" }, "ลูกค้ารายนี้ไม่มีบัญชีที่เปิดใช้งานแล้ว จึงแก้ไขไม่ได้ (อ่านอย่างเดียว)")] : []),
    el("dl", { class: "detail__grid" }, rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
    el("div", { class: "actions" }, actions),
    el("h3", { class: "bt-h3" }, "สมาชิก"),
    table([
      { label: "ชื่อ", render: (m) => m.name || CLOSED_TH[m.status] || "—" },
      { label: "อีเมล", render: (m) => m.email || "—" },
      { label: "โทรศัพท์", render: (m) => m.phone || "—" },
      { label: "LINE", render: (m) => m.line_id || "—" },
      { label: "บทบาท", render: (m) => ROLE_TH[m.role] || m.role },
      { label: "ยืนยันอีเมล", render: (m) => (m.verified ? "ยืนยันแล้ว" : "ยังไม่ยืนยัน") },
      { label: "สถานะบัญชี", render: (m) => badge(m.status) },
      { label: "สมัครเมื่อ", render: (m) => fmtDate(m.registered_at) },
      { label: "", render: (m) => memberActions(d, m) },
    ], d.members, null, "ไม่มีสมาชิกที่เปิดบัญชีอยู่"),
    el("h3", { class: "bt-h3" }, "License"),
    table([
      { label: "ผลิตภัณฑ์", render: (r) => `${r.product} · ${r.edition}` },
      { label: "ระยะ", key: "term" },
      { label: "สถานะ", render: (r) => badge(r.status) },
      { label: "Seat", render: (r) => `${r.seats_used}/${r.seats}`, num: true },
      { label: "หมดอายุ", render: (r) => (r.expires_at ? fmtDate(r.expires_at) : r.term === "lifetime" ? "ตลอดอายุ" : "เริ่มนับเมื่อ Activate") },
    ], lic.items, (r) => { show("licenses"); openLicense(r.license_id); }, "ยังไม่มี License"),
    el("h3", { class: "bt-h3" }, "Activate ล่าสุด (สูงสุด 10 รายการ)"),
    table([
      { label: "เครื่อง", render: (r) => r.device_label || "—" },
      { label: "ผู้ใช้", render: (r) => r.user || "—" },
      { label: "แอป", render: (r) => `${r.app_product} ${r.app_version || ""}` },
      { label: "สถานะ", render: (r) => badge(r.status) },
      { label: "Activate", render: (r) => fmtDate(r.activated_at) },
    ], d.activations.recent, null, "ยังไม่มีการ Activate"),
    el("h3", { class: "bt-h3" }, "ดาวน์โหลดล่าสุด (สูงสุด 10 รายการ)"),
    table([
      { label: "ผลิตภัณฑ์", render: (r) => `${r.product} ${r.version}` },
      { label: "ผู้ใช้", render: (r) => r.user || "—" },
      { label: "เวลา", render: (r) => fmtDate(r.at) },
    ], d.downloads.recent, null, "ยังไม่มีการดาวน์โหลด"),
  );
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ------------------------------------------------------------------ organizations (BT-06.01.02)

const OPEN = ["active", "locked"];

function memberActions(d, m) {
  if (!can("bt_admin", "bt_sales") || m.role === "org_owner") return "";
  const open = OPEN.includes(m.status);
  const label = m.email || CLOSED_TH[m.status] || "สมาชิก";
  return el("span", { class: "actions" },
    open ? btn(m.role === "org_admin" ? "เปลี่ยนเป็นสมาชิก" : "เปลี่ยนเป็นผู้ดูแล", () => orgChange(d,
      "PATCH", `/members/${m.user_id}`, { version: d.version, role: m.role === "org_admin" ? "org_member" : "org_admin" },
      "เปลี่ยนบทบาทแล้ว"), "ghost") : null,
    open && can("bt_admin") ? btn("ตั้งเป็นเจ้าของ", async () => {
      const ok = await ask(`โอนความเป็นเจ้าของให้ ${label}`, [{ name: "confirm", required: true,
        label: "พิมพ์ OWNER เพื่อยืนยัน (เจ้าของเดิมจะเป็นผู้ดูแล)" }], "โอนความเป็นเจ้าของ", true);
      if (ok && ok.confirm === "OWNER") orgChange(d, "POST", "/owner", { version: d.version, user_id: m.user_id }, "โอนความเป็นเจ้าของแล้ว");
    }, "secondary") : null,
    btn("นำออก", async () => {
      const ok = await ask(`นำ ${label} ออกจาก ${d.name}`, [{ name: "confirm", required: true,
        label: "พิมพ์ REMOVE เพื่อยืนยัน (บุคคลนี้จะใช้ License ขององค์กรนี้ไม่ได้อีก)" }], "นำออก", true);
      if (ok && ok.confirm === "REMOVE") orgChange(d, "DELETE", `/members/${m.user_id}?version=${d.version}`, undefined, "นำสมาชิกออกแล้ว");
    }, "danger"));
}

async function orgChange(d, method, path, body, message) {
  try {
    await api(method, `/organizations/${encodeURIComponent(d.organization_id)}${path}`, body);
  } catch (e) {
    if (e.status === 401) return;
    flash(e.status === 409 ? `ทำรายการไม่ได้: ${e.message} (ระบบโหลดข้อมูลล่าสุดให้แล้ว)` : errorText(e),
      e.status === 409 ? "warning" : "danger");
    if (e.status === 409) openCustomer(d.organization_id);
    return;
  }
  flash(message);
  openCustomer(d.organization_id);
  loaders.customers();
}

async function addMember(d) {
  const v = await ask(`เพิ่มสมาชิกใน ${d.name}`, [
    { name: "email", label: "อีเมลของผู้ที่สมัครบัญชีบนเว็บไซต์แล้ว", type: "email", required: true, maxlength: 254 },
    { name: "role", label: "บทบาท", options: ["org_member", "org_admin"], value: "org_member" },
  ], "เพิ่มสมาชิก");
  if (v && v.email) orgChange(d, "POST", "/members", { version: d.version, email: v.email, role: v.role }, "เพิ่มสมาชิกแล้ว");
}

async function createOrganization() {
  const v = await ask("สร้างองค์กรลูกค้า", [
    { name: "name", label: "ชื่อองค์กร", required: true, maxlength: 200 },
    { name: "owner_email", label: "อีเมลเจ้าขององค์กร (ต้องสมัครบัญชีบนเว็บไซต์แล้ว)", type: "email", required: true, maxlength: 254 },
    { name: "notes", label: "บันทึกภายใน (ไม่บังคับ)", type: "textarea", maxlength: 2000, rows: 3 },
  ], "สร้างองค์กร");
  if (!v || !v.name || !v.owner_email) return;
  const org = await run(() => api("POST", "/organizations", { name: v.name, owner_email: v.owner_email, notes: v.notes || null },
    { "Idempotency-Key": crypto.randomUUID() }), "สร้างองค์กรแล้ว");
  if (org) { loaders.customers(); openCustomer(org.organization_id); }
}

async function editCustomer(d) {
  const v = await ask(`แก้ไขข้อมูลลูกค้า: ${d.name}`, [
    { name: "name", label: "ชื่อองค์กร", value: d.name, required: true, maxlength: 200 },
    { name: "notes", label: "บันทึกภายใน (ลูกค้าไม่เห็น, ไม่เกิน 2,000 ตัวอักษร)", type: "textarea", value: d.notes || "",
      maxlength: 2000, rows: 5, help: "Audit Log เก็บเพียงว่ามีการแก้บันทึก ไม่เก็บข้อความ" },
  ], "บันทึก");
  if (!v) return;
  if (!v.name) { flash("กรุณากรอกชื่อองค์กร", "warning"); return; }
  const body = { version: d.version };
  if (v.name !== d.name) body.name = v.name;
  if (v.notes !== (d.notes || "")) body.notes = v.notes || null;
  if (Object.keys(body).length === 1) { flash("ไม่มีข้อมูลที่เปลี่ยนแปลง", "warning"); return; }
  await saveCustomer(d.organization_id, body, crypto.randomUUID());
}

/* The same Idempotency-Key is reused when retrying after a network failure, so a save cannot apply twice. */
async function saveCustomer(id, body, key) {
  try {
    await api("PATCH", `/customers/${encodeURIComponent(id)}`, body, { "Idempotency-Key": key });
  } catch (e) {
    if (e.status === 401) return;
    if (!e.status) {
      $("#flash").replaceChildren(el("div", { class: "bt-alert bt-alert--danger", role: "alert" },
        `บันทึกไม่สำเร็จ: ${NETWORK_ERROR} `,
        el("button", { class: "bt-btn bt-btn--ghost bt-btn--sm", type: "button", onclick: () => saveCustomer(id, body, key) },
          "ลองบันทึกอีกครั้ง")));
      return;
    }
    flash(e.status === 409 ? "บันทึกไม่ได้: ข้อมูลลูกค้าถูกเปลี่ยนโดยผู้อื่นหรือไม่สามารถแก้ไขได้ ระบบโหลดข้อมูลล่าสุดให้แล้ว ตรวจสอบแล้วแก้ไขอีกครั้ง"
      : errorText(e), e.status === 409 ? "warning" : "danger");
    if (e.status === 409) openCustomer(id);
    return;
  }
  flash("บันทึกข้อมูลลูกค้าแล้ว");
  openCustomer(id);
  loaders.customers();
}

/* Licences of one organization: filter by its id (a name search would also match similarly named customers). */
function openLicensesFor(org) {
  const form = document.querySelector('form[data-search="licenses"]');
  form.reset();
  form.elements.organization_id.value = org.organization_id;
  const note = $("#licenses-org");
  note.replaceChildren(`เฉพาะองค์กร: ${org.name} `, el("button", { class: "bt-btn bt-btn--ghost bt-btn--sm", type: "button",
    onclick: () => { form.elements.organization_id.value = ""; note.hidden = true; loaders.licenses(); } }, "แสดงทุกองค์กร"));
  note.hidden = false;
  state.pages.licenses = { offset: 0, limit: 50 };
  show("licenses");
}

/* Every licence change sends the updated_at it was based on: if someone else saved first, the server answers 409. */
async function patchLicense(d, body, message) {
  try {
    await api("PATCH", `/licenses/${d.license_id}`, { ...body, expected_updated_at: d.updated_at });
  } catch (e) {
    if (e.status === 401) return false;
    flash(e.status === 409 && e.code === "BT-LIC-4429" && /someone else/.test(e.message)
      ? "บันทึกไม่ได้: License นี้ถูกแก้ไขโดยผู้อื่น ระบบโหลดข้อมูลล่าสุดให้แล้ว" : errorText(e),
    e.status === 409 ? "warning" : "danger");
    if (e.status === 409) openLicense(d.license_id);
    return false;
  }
  flash(message);
  openLicense(d.license_id);
  loaders.licenses();
  return true;
}

async function issueLicense(org) {
  const v = await ask(`ออก License ให้ ${org.name}`, [
    { name: "edition", label: "Edition", options: ["professional", "enterprise", "runtime-pro"], value: "professional" },
    { name: "term", label: "ระยะเวลา", options: ["annual", "lifetime"], value: "annual",
      help: "Professional / Runtime Pro = annual, Enterprise = lifetime (ตาม Feature Matrix)" },
    { name: "seats", label: "จำนวน Seat (เครื่อง)", type: "number", value: "1", min: 1, max: 10000, required: true },
    { name: "order_reference", label: "เลขคำสั่งซื้อ / สัญญา", maxlength: 100 },
  ], "ออก License");
  if (!v) return;
  const product = v.edition === "runtime-pro" ? "vision-runtime" : "vision-forge";
  const lic = await run(() => api("POST", "/licenses", { organization_id: org.organization_id, product, edition: v.edition,
    term: v.term, seats: Number(v.seats), order_reference: v.order_reference || null },
  { "Idempotency-Key": crypto.randomUUID() }), "ออก License แล้ว");
  if (lic) { openLicensesFor(org); openLicense(lic.license_id); }
}

// ------------------------------------------------------------------ users (BT-06.01.03)

const USER_STATUS_TH = { active: "ใช้งานอยู่", locked: "ถูกล็อก", closed: "ปิดบัญชีแล้ว", deleted: "ลบข้อมูลแล้ว" };

loaders.users = async () => {
  const box = $("#users-table");
  loading(box);
  let data;
  try {
    data = await api("GET", `/users?${formParams($("#users-form"), "users")}`);
  } catch (e) {
    loadFailed(box, e, loaders.users);
    return;
  }
  box.replaceChildren(table([
    { label: "อีเมล", render: (u) => u.email || USER_STATUS_TH[u.status] },
    { label: "ชื่อ", render: (u) => u.name || "—" },
    { label: "องค์กร", render: (u) => u.organizations.map((o) => `${o.name} (${ROLE_TH[o.role] || o.role})`).join(", ") || "—" },
    { label: "อีเมลยืนยัน", render: (u) => (u.email_verified ? "แล้ว" : "ยัง") },
    { label: "สถานะ", render: (u) => el("span", {}, badge(u.status), u.login_locked_until ? " ล็อกชั่วคราว" : "") },
    { label: "สมัครเมื่อ", render: (u) => fmtDate(u.created_at) },
  ], data.items, (u) => openUser(u.user_id), "ไม่พบผู้ใช้ตามเงื่อนไขที่เลือก"), pager("users", data.total, loaders.users));
};

async function openUser(id) {
  const box = $("#user-detail");
  box.hidden = false;
  loading(box);
  let u;
  try {
    u = await api("GET", `/users/${encodeURIComponent(id)}`);
  } catch (e) {
    loadFailed(box, e, () => openUser(id));
    return;
  }
  const open = ["active", "locked"].includes(u.status);
  const sessions = Object.entries(u.active_sessions || {}).map(([k, v]) => `${k} ${v}`).join(", ") || "ไม่มี";
  const rows = [
    ["อีเมล", u.email || USER_STATUS_TH[u.status]], ["ชื่อ", u.name || "—"], ["โทรศัพท์", u.phone || "—"],
    ["LINE", u.line_id || "—"], ["สถานะ", badge(u.status)], ["ยืนยันอีเมล", u.email_verified ? "แล้ว" : "ยังไม่ยืนยัน"],
    ["ล็อกชั่วคราวถึง", fmtDate(u.login_locked_until)], ["Session ที่ใช้งานอยู่", sessions],
    ["ใช้งานล่าสุด", fmtDate(u.last_seen_at)], ["สมัครเมื่อ", fmtDate(u.created_at)], ["ปิดบัญชีเมื่อ", fmtDate(u.closed_at)],
  ];
  const acts = [];
  const post = (path, body, msg) => async () => {
    if (await run(() => api("POST", `/users/${encodeURIComponent(id)}/${path}`, body), msg) !== undefined) {
      openUser(id); loaders.users();
    }
  };
  if (open && can("bt_admin", "bt_support")) {
    if (u.status === "active") acts.push(btn("ล็อกบัญชี", async () => {
      const v = await ask("ล็อกบัญชีนี้", [{ name: "reason", label: "เหตุผล (บันทึกใน Audit Log)", type: "textarea", required: true }],
        "ล็อกบัญชี", true);
      if (v && v.reason) await post("lock", { reason: v.reason }, "ล็อกบัญชีแล้ว และออกจากระบบทุกเครื่องแล้ว")();
    }, "danger"));
    if (u.status === "locked" || u.login_locked_until) acts.push(btn("ปลดล็อก", post("unlock", {}, "ปลดล็อกแล้ว")));
    acts.push(btn("ออกจากระบบทุกเครื่อง", post("sessions/revoke", undefined, "ออกจากระบบทุกเครื่องแล้ว"), "secondary"));
    if (!u.email_verified) acts.push(btn("ส่งอีเมลยืนยันอีกครั้ง", post("verification-email", undefined, "ส่งอีเมลยืนยันแล้ว"), "ghost"));
    if (u.status === "active") acts.push(btn("ส่งลิงก์ตั้งรหัสผ่านใหม่", post("password-reset", undefined, "ส่งลิงก์ตั้งรหัสผ่านใหม่แล้ว"), "ghost"));
  }
  box.replaceChildren(
    el("h2", { class: "bt-h3" }, "รายละเอียดผู้ใช้"),
    ...(open ? [] : [el("div", { class: "bt-alert bt-alert--warning" }, "บัญชีนี้ปิดแล้ว ข้อมูลส่วนบุคคลถูกซ่อนและแก้ไขไม่ได้")]),
    el("dl", { class: "detail__grid" }, rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
    el("div", { class: "actions" }, acts),
    el("h3", { class: "bt-h3" }, "องค์กร"),
    table([{ label: "องค์กร", key: "name" }, { label: "บทบาท", render: (o) => ROLE_TH[o.role] || o.role }],
      u.organizations, (o) => { show("customers"); openCustomer(o.organization_id); }, "ไม่ได้อยู่ในองค์กรใด"),
  );
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}

// Education (owner 2026-12-16): Professional features for a course, not for commercial use. Staff choose the end
// date; the server allows at most FIXED_TERM_MAX_DAYS after the start and is the source of truth.
const FIXED_TERM_MAX_DAYS = 365;

function isoDate(d) { return d.toISOString().slice(0, 10); }

function addDays(date, days) { const d = new Date(date); d.setUTCDate(d.getUTCDate() + days); return d; }

async function issueEducation(org) {
  const today = new Date();
  const v = await ask(`ออก License Education ให้ ${org.name}`, [
    { name: "expires_at", label: "วันสิ้นสุด (ใช้ได้ถึงสิ้นวันนี้ เวลา UTC)", type: "date",
      value: isoDate(addDays(today, 30)), min: isoDate(addDays(today, 1)),
      max: isoDate(addDays(today, FIXED_TERM_MAX_DAYS - 1)), required: true,
      help: "ฟีเจอร์เท่า Professional · ใช้เพื่อการศึกษาเท่านั้น ห้ามใช้เชิงพาณิชย์ · นานสุด 1 ปีนับจากวันออก" },
    { name: "seats", label: "จำนวน Seat (เครื่อง)", type: "number", value: "1", min: 1, max: 10000, required: true },
    { name: "order_reference", label: "ชื่อคอร์ส / รุ่น / เลขอ้างอิง", maxlength: 100 },
  ], "ออก License Education");
  if (!v) return;
  const lic = await run(() => api("POST", "/licenses", { organization_id: org.organization_id, product: "vision-forge",
    edition: "education", term: "fixed", seats: Number(v.seats), expires_at: `${v.expires_at}T23:59:59Z`,
    order_reference: v.order_reference || null },
  { "Idempotency-Key": crypto.randomUUID() }), "ออก License Education แล้ว");
  if (lic) { openLicensesFor(org); openLicense(lic.license_id); }
}

async function changeFixedEnd(d) {
  const start = new Date(d.starts_at);
  const v = await ask("เปลี่ยนวันสิ้นสุด", [{ name: "expires_at", label: "วันสิ้นสุดใหม่ (UTC)", type: "date",
    value: d.expires_at.slice(0, 10), min: isoDate(addDays(new Date(), 1)),
    max: isoDate(addDays(start, FIXED_TERM_MAX_DAYS - 1)), required: true,
    help: "นานสุด 1 ปีนับจากวันเริ่ม ถ้าต้องการนานกว่านั้นให้ออก License ใหม่" },
  { name: "reason", label: "หมายเหตุ", maxlength: 500 }]);
  if (!v) return;
  if (await run(() => api("PATCH", `/licenses/${d.license_id}`, { expires_at: `${v.expires_at}T23:59:59Z`,
    reason: v.reason || null, expected_updated_at: d.updated_at }), "บันทึกแล้ว") !== undefined) { openLicense(d.license_id); loaders.licenses(); }
}

// ------------------------------------------------------------------ licences

loaders.licenses = async () => {
  const form = document.querySelector('form[data-search="licenses"]');
  const data = await run(() => api("GET", `/licenses?${formParams(form, "licenses")}`));
  if (!data) return;
  $("#licenses-table").replaceChildren(table([
    { label: "องค์กร", key: "organization" },
    { label: "ผลิตภัณฑ์", render: (r) => `${r.product} · ${r.edition}` },
    { label: "ระยะ", key: "term" },
    { label: "สถานะ", render: (r) => badge(r.status) },
    { label: "Seat", render: (r) => `${r.seats_used}/${r.seats}`, num: true },
    { label: "หมดอายุ", render: (r) => (r.expires_at ? fmtDate(r.expires_at) : r.term === "lifetime" ? "ตลอดอายุ" : "เริ่มนับเมื่อ Activate") },
    { label: "อ้างอิง", render: (r) => r.order_reference || "—" },
  ], data.items, (r) => openLicense(r.license_id)), pager("licenses", data.total, loaders.licenses));
};

async function openLicense(id) {
  const d = await run(() => api("GET", `/licenses/${encodeURIComponent(id)}`));
  if (!d) return;
  const box = $("#license-detail");
  const rows = [
    ["License ID", el("span", { class: "bt-mono" }, d.license_id)], ["องค์กร", d.organization],
    ["ผลิตภัณฑ์", `${d.product} · ${d.edition} · ${d.term}`], ["สถานะ", badge(d.status)],
    ["เหตุผลล่าสุด", d.status_reason || "—"], ["เริ่ม", fmtDate(d.starts_at)], ["หมดอายุ", fmtDate(d.expires_at)],
    ["Seat", `${d.seats_used}/${d.seats}`], ["เลขคำสั่งซื้อ", d.order_reference || "—"], ["Catalog version", d.catalog_version],
  ];
  if (d.term === "trial") rows.push(["ระยะ Trial", `${trialDays(d)} วัน${d.starts_at ? "" : " (เริ่มนับเมื่อ Activate)"}`]);
  const acts = [];
  if (can("bt_admin", "bt_sales") && d.term === "annual") acts.push(btn("ต่ออายุ 1 ปี", () => renew(d)));
  if (can("bt_admin", "bt_sales") && d.term === "fixed" && d.status !== "revoked") acts.push(btn("เปลี่ยนวันสิ้นสุด", () => changeFixedEnd(d)));
  if (can("bt_admin", "bt_sales") && d.term !== "trial") acts.push(btn("เปลี่ยนจำนวน Seat", () => changeSeats(d)));
  if (can("bt_admin", "bt_sales") && d.status !== "revoked") acts.push(btn("แก้เลขคำสั่งซื้อ", async () => {
    const v = await ask("เลขคำสั่งซื้อ / สัญญา", [{ name: "order_reference", label: "เลขอ้างอิง (เว้นว่าง = ลบ)",
      value: d.order_reference || "", maxlength: 100 }]);
    if (v) await patchLicense(d, { order_reference: v.order_reference || null }, "บันทึกเลขคำสั่งซื้อแล้ว");
  }, "ghost"));
  if (can("bt_admin") && d.term === "trial" && d.status !== "revoked") {
    acts.push(btn("+7 วัน", () => setTrialDays(d, trialDays(d) + 7)));
    acts.push(btn("ตั้งเป็น 30 วัน", () => setTrialDays(d, 30)));
    acts.push(btn("กำหนดจำนวนวัน", () => askTrialDays(d), "secondary"));
  }
  if (can("bt_admin") && d.status === "active") acts.push(btn("ระงับชั่วคราว", () => setStatus(d, "suspended"), "secondary"));
  if (can("bt_admin") && d.status === "suspended") acts.push(btn("เปิดใช้งานอีกครั้ง", () => setStatus(d, "active")));
  if (can("bt_admin") && d.status !== "revoked") acts.push(btn("เพิกถอน", () => setStatus(d, "revoked"), "danger"));
  box.replaceChildren(
    el("h2", { class: "bt-h3" }, "รายละเอียด License"),
    el("dl", { class: "detail__grid" }, rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
    el("div", { class: "actions" }, acts),
    el("h3", { class: "bt-h3" }, "Entitlements"),
    el("div", { class: "ents" }, Object.entries(d.entitlements).map(([k, v]) => el("div", {}, `${k} = ${v === -1 ? "unlimited" : v}`))),
    el("h3", { class: "bt-h3" }, "ประวัติการ Activate"),
    activationsTable(d.activations, () => openLicense(id)),
    el("h3", { class: "bt-h3" }, "ประวัติการเปลี่ยนแปลง (ล่าสุด 50 รายการ)"),
    table([
      { label: "เวลา", render: (h) => fmtDate(h.at) },
      { label: "ผู้ทำ", render: (h) => h.actor || "ระบบ / ลูกค้า" },
      { label: "Action", render: (h) => el("span", { class: "bt-mono" }, `${h.action}${h.actions ? " · " + h.actions.join(", ") : ""}`) },
      { label: "เหตุผล", render: (h) => h.reason || "—" },
    ], d.history || [], null, "ยังไม่มีประวัติ"),
  );
  box.hidden = false;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}

function btn(label, onclick, kind = "primary") {
  return el("button", { class: `bt-btn bt-btn--${kind} bt-btn--sm`, type: "button", onclick }, label);
}

async function renew(d) {
  const base = d.expires_at && new Date(d.expires_at) > new Date() ? new Date(d.expires_at) : new Date();
  base.setUTCDate(base.getUTCDate() + 365);
  const v = await ask("ต่ออายุ License", [{ name: "expires_at", label: "วันหมดอายุใหม่ (UTC)", type: "date",
    value: base.toISOString().slice(0, 10), required: true }, { name: "reason", label: "หมายเหตุ / เลขคำสั่งซื้อ", maxlength: 500 }]);
  if (!v) return;
  await patchLicense(d, { expires_at: `${v.expires_at}T23:59:59Z`, reason: v.reason || null }, "ต่ออายุแล้ว");
}

const TRIAL_DEFAULT_DAYS = 7;  // catalog trial_days (server is the source of truth)

function trialDays(d) {
  if (d.trial_days) return d.trial_days;
  if (d.starts_at && d.expires_at) return Math.round((new Date(d.expires_at) - new Date(d.starts_at)) / 86400000);
  return TRIAL_DEFAULT_DAYS;
}

const TRIAL_SOFT_MAX_DAYS = 30;  // owner 2026-12-14: should not exceed 30 days (longer = reason required)

async function setTrialDays(d, days, reason = null) {
  if (days > TRIAL_SOFT_MAX_DAYS && !reason) {
    const v = await ask(`Trial ${days} วัน — เกิน ${TRIAL_SOFT_MAX_DAYS} วันที่กำหนดไว้`, [{ name: "reason", required: true, maxlength: 500,
      label: "เหตุผล (จำเป็นเมื่อเกิน 30 วัน, บันทึกใน audit log)" }], "ยืนยันเกิน 30 วัน", true);
    if (!v) return;
    reason = v.reason;
  }
  await patchLicense(d, { trial_days: days, reason }, `ตั้งระยะ Trial เป็น ${days} วันแล้ว`);
}

async function askTrialDays(d) {
  const v = await ask("กำหนดระยะ Trial", [{ name: "days", label: "จำนวนวันทั้งหมด นับจากวันเริ่ม (ไม่ควรเกิน 30 วัน)", type: "number",
    value: trialDays(d), min: 1, max: 365, required: true }, { name: "reason", label: "หมายเหตุ", maxlength: 500 }]);
  if (v) await setTrialDays(d, Number(v.days), v.reason || null);
}

async function changeSeats(d) {
  const v = await ask("เปลี่ยนจำนวน Seat", [{ name: "seats", label: `จำนวน Seat (ใช้อยู่ ${d.seats_used})`, type: "number",
    value: d.seats, min: Math.max(1, d.seats_used), max: 10000, required: true }]);
  if (!v) return;
  await patchLicense(d, { seats: Number(v.seats) }, "บันทึกแล้ว");
}

async function setStatus(d, status) {
  const labels = { suspended: "ระงับ License ชั่วคราว", active: "เปิดใช้งาน License อีกครั้ง", revoked: "เพิกถอน License (ย้อนกลับไม่ได้)" };
  const fields = status === "active" ? [] : [{ name: "reason", label: "เหตุผล (บันทึกใน Audit Log)", type: "textarea", required: true }];
  const v = await ask(labels[status], fields, "ยืนยัน", status === "revoked");
  if (!v) return;
  if (status !== "active" && !v.reason) { flash("ต้องระบุเหตุผล", "warning"); return; }
  await patchLicense(d, { status, reason: v.reason || null }, "บันทึกแล้ว");
}

// ------------------------------------------------------------------ devices

function activationsTable(items, after) {
  return table([
    { label: "เครื่อง", render: (r) => r.device_label || "—" },
    { label: "Fingerprint", render: (r) => el("span", { class: "bt-mono" }, r.fingerprint) },
    { label: "ผู้ใช้", render: (r) => r.user || "—" },
    { label: "Seat", key: "seat_no", num: true },
    { label: "แอป", render: (r) => `${r.app_product} ${r.app_version || ""}` },
    { label: "สถานะ", render: (r) => el("span", {}, badge(r.status), r.end_reason ? ` ${r.end_reason}` : "") },
    { label: "Activate", render: (r) => fmtDate(r.activated_at) },
    { label: "ตรวจสอบล่าสุด", render: (r) => fmtDate(r.last_refresh_at) },
    { label: "", render: (r) => (r.status === "active" && can("bt_admin", "bt_support")
      ? btn("Reset", async (e) => {
        e.stopPropagation();
        const ok = await ask("Reset เครื่องนี้", [{ name: "confirm", label: "พิมพ์ RESET เพื่อยืนยัน (ไม่นับเป็นการย้ายเครื่องของลูกค้า)", required: true }], "Reset", true);
        if (!ok || ok.confirm !== "RESET") return;
        if (await run(() => api("POST", `/activations/${r.activation_id}/reset`), "Reset แล้ว: Seat ว่าง") !== undefined) after();
      }, "danger") : null) },
  ], items);
}

loaders.devices = async () => {
  const form = document.querySelector('form[data-search="devices"]');
  const data = await run(() => api("GET", `/activations?${formParams(form, "devices")}`));
  if (!data) return;
  $("#devices-table").replaceChildren(activationsTable(data.items, loaders.devices), pager("devices", data.total, loaders.devices));
};

// ------------------------------------------------------------------ download statistics (BT-06.01.06)

const GROUP_LABEL = { day: "วัน", week: "สัปดาห์ (เริ่มวันจันทร์)", month: "เดือน" };

/* Single-series column chart: one accent colour, no legend, value on hover/focus, table view below. */
function columnChart(series, unit) {
  const max = Math.max(1, ...series.map((p) => p.downloads));
  const bars = series.map((p) => {
    const label = `${p.period}: ${p.downloads.toLocaleString("th-TH")} ครั้ง`;
    const bar = el("div", { class: "chart__bar" });
    bar.style.height = `${(p.downloads / max) * 100}%`; // CSSOM, allowed under style-src 'self'
    return el("div", { class: "chart__col", title: label, tabindex: "0", "aria-label": label }, bar);
  });
  return el("figure", { class: "chart" },
    el("div", { class: "chart__axis bt-caption" }, el("span", {}, max.toLocaleString("th-TH")),
      el("span", {}, (max / 2).toLocaleString("th-TH", { maximumFractionDigits: 1 })), el("span", {}, "0")),
    el("div", { class: "chart__plot", role: "img", "aria-label": `จำนวนดาวน์โหลดราย${unit} ${series.length} ช่วง สูงสุด ${max} ครั้ง` }, ...bars),
    el("figcaption", { class: "bt-caption" }, `จำนวนดาวน์โหลดราย${unit} · ${series[0]?.period || ""} ถึง ${series.at(-1)?.period || ""}`));
}

loaders.downloads = async () => {
  const box = $("#downloads-view");
  const form = document.querySelector('form[data-search="downloads"]');
  const qs = new URLSearchParams([...new FormData(form)].filter(([, v]) => v !== ""));
  $("#downloads-csv").href = `${API}/reports/downloads.csv?${qs}`;
  loading(box);
  let d;
  try { d = await api("GET", `/downloads/stats?${qs}`); } catch (e) { loadFailed(box, e, loaders.downloads); return; }
  const unit = GROUP_LABEL[d.group];
  const cards = [["ดาวน์โหลดทั้งหมด", d.total], ["ผู้ใช้ไม่ซ้ำ", d.unique_users],
    ["ลิงก์ที่สร้าง", d.links_created], ["ลิงก์ที่ถูกใช้", d.links_used]];
  box.replaceChildren(
    el("div", { class: "stats" }, ...cards.map(([label, v]) => el("div", { class: "bt-card stat" },
      el("div", { class: "bt-caption" }, label), el("div", { class: "stat__value" }, v.toLocaleString("th-TH"))))),
    d.total ? columnChart(d.series, unit) : el("div", { class: "bt-empty" }, "ไม่มีการดาวน์โหลดในช่วงนี้"),
    el("h2", { class: "bt-h4" }, "แยกตามรุ่น"),
    table([{ label: "ผลิตภัณฑ์", render: (r) => r.product }, { label: "รุ่น", render: (r) => el("span", { class: "bt-mono" }, r.version) },
      { label: "ดาวน์โหลด", render: (r) => r.downloads.toLocaleString("th-TH") }], d.by_version, null, "ไม่มีการดาวน์โหลดในช่วงนี้"),
    el("details", {}, el("summary", {}, "ดูเป็นตาราง"),
      table([{ label: unit, render: (r) => r.period }, { label: "ดาวน์โหลด", render: (r) => r.downloads.toLocaleString("th-TH") }], d.series)));
  await loadTelemetry(qs);
};

// ------------------------------------------------------------------ opt-in telemetry (BT-06.01.14)

const EVENT_TH = { app_started: "เปิดแอป", project_created: "สร้างโปรเจกต์", dataset_imported: "นำเข้า Dataset",
  annotation_session: "เปิดหน้าทำ Annotation", auto_label_used: "ใช้ Auto Label", training_started: "เริ่ม Train",
  training_finished: "Train จบ", export: "Export โมเดล", runtime_started: "เปิด Runtime",
  inference_session: "รัน Inference", update_check: "ตรวจอัปเดต", error: "ข้อผิดพลาด" };

async function loadTelemetry(qs) {
  const box = $("#telemetry-view");
  const params = new URLSearchParams([...qs].filter(([k]) => k !== "group"));
  loading(box);
  let t;
  try { t = await api("GET", `/telemetry?${params}`); } catch (e) { loadFailed(box, e, () => loadTelemetry(qs)); return; }
  const n = (v) => v.toLocaleString("th-TH");
  const peak = Math.max(0, ...t.active_installs.map((r) => r.installs));
  const latest = t.active_installs.at(-1)?.installs || 0;
  if (!t.by_event.length) {
    box.replaceChildren(el("div", { class: "bt-empty" }, "ยังไม่มีข้อมูลการใช้งานในช่วงนี้ (ผู้ใช้ยังไม่ได้เปิดยินยอม หรือยังไม่มีเครื่องส่งมา)"));
    return;
  }
  box.replaceChildren(
    el("div", { class: "stats" },
      ...[["เครื่องที่ใช้งานวันล่าสุด", latest], ["เครื่องที่ใช้งานสูงสุดต่อวัน", peak]].map(([label, v]) =>
        el("div", { class: "bt-card stat" }, el("div", { class: "bt-caption" }, label), el("div", { class: "stat__value" }, n(v))))),
    el("h3", { class: "bt-h4" }, "เหตุการณ์"),
    table([{ label: "เหตุการณ์", render: (r) => EVENT_TH[r.event] || r.event },
      { label: "ค่า", render: (r) => el("span", { class: "bt-mono" }, r.value || "-") },
      { label: "จำนวน", render: (r) => n(r.count) }], t.by_event),
    el("h3", { class: "bt-h4" }, "การเปิดแอปแยกตามรุ่นและระบบปฏิบัติการ"),
    table([{ label: "ผลิตภัณฑ์", render: (r) => r.product }, { label: "รุ่น", render: (r) => el("span", { class: "bt-mono" }, r.app_version) },
      { label: "OS", render: (r) => r.os }, { label: "จำนวน", render: (r) => n(r.count) }], t.app_starts_by_version, null, "ยังไม่มีการเปิดแอปในช่วงนี้"),
    el("p", { class: "bt-caption" }, "จำนวนเครื่องนับแยกรายวัน รวมข้ามวันไม่ได้ เพราะระบบไม่เก็บตัวระบุเครื่องที่ติดตามข้ามวัน"));
}

// ------------------------------------------------------------------ application versions (BT-06.01.07)

const PLATFORMS = ["windows-x64", "macos-arm64", "linux-x64", "linux-arm64"];
const RELEASE_TH = { draft: "ร่าง", published: "เผยแพร่แล้ว", withdrawn: "ถอนแล้ว" };

loaders.releases = async () => {
  const box = $("#releases-table");
  const form = document.querySelector('form[data-search="releases"]');
  const qs = new URLSearchParams([...new FormData(form)].filter(([, v]) => v !== ""));
  loading(box);
  let d;
  try { d = await api("GET", `/releases?${qs}`); } catch (e) { loadFailed(box, e, loaders.releases); return; }
  box.replaceChildren(table([
    { label: "ผลิตภัณฑ์", render: (r) => r.product },
    { label: "เวอร์ชัน", render: (r) => el("span", { class: "bt-mono" }, r.version) },
    { label: "Channel", render: (r) => r.channel },
    { label: "สถานะ", render: (r) => badge(r.status) },
    { label: "แพลตฟอร์ม", render: (r) => r.files.map((f) => f.platform).join(", ") || "—" },
    { label: "เผยแพร่เมื่อ", render: (r) => fmtDate(r.published_at) },
  ], d.items, (r) => openRelease(r), "ยังไม่มีเวอร์ชันที่ลงทะเบียน"));
};

function fileFields(f = {}) {
  return [
    { name: "platform", label: "แพลตฟอร์ม", options: PLATFORMS, value: f.platform || "windows-x64" },
    { name: "file_name", label: "ชื่อไฟล์ตัวติดตั้ง (ไม่มี path)", value: f.file_name || "", maxlength: 200 },
    { name: "sha256", label: "SHA-256 ของไฟล์ (64 ตัวอักษร hex ตัวเล็ก)", value: f.sha256 || "", maxlength: 64 },
    { name: "size", label: "ขนาดไฟล์ (byte)", type: "number", value: f.size || "", min: 1 },
  ];
}
const fileOf = (v) => ({ platform: v.platform, file_name: v.file_name, sha256: v.sha256.toLowerCase(), size: Number(v.size) });

$("#create-release").addEventListener("click", async () => {
  const v = await ask("ลงทะเบียนเวอร์ชันใหม่ (ร่าง)", [
    { name: "product", label: "ผลิตภัณฑ์", options: ["vision-forge", "vision-runtime"] },
    { name: "version", label: "เวอร์ชัน (เช่น 1.0.0 หรือ 1.1.0-beta.1)", required: true, maxlength: 40 },
    { name: "channel", label: "Channel", options: ["stable", "beta"] },
    ...fileFields(),
    { name: "min_supported_version", label: "เวอร์ชันต่ำสุดที่ยังรองรับ (ต่ำกว่านี้ต้องอัปเดต, เว้นว่างได้)", maxlength: 40 },
    { name: "release_notes", label: "Release notes (ลูกค้าเห็น)", type: "textarea", maxlength: 5000, rows: 4 },
  ], "บันทึกเป็นร่าง");
  if (!v || !v.version) return;
  const body = { product: v.product, version: v.version, channel: v.channel,
    files: v.file_name ? [fileOf(v)] : [], release_notes: v.release_notes || null,
    min_supported_version: v.min_supported_version || null };
  const r = await run(() => api("POST", "/releases", body, { "Idempotency-Key": crypto.randomUUID() }), "บันทึกร่างแล้ว");
  if (r) { loaders.releases(); openRelease(r); }
});

async function releaseCall(method, r, path, body, msg) {
  try {
    const out = await api(method, `/releases/${encodeURIComponent(r.release_id)}${path}`, { row_version: r.row_version, ...body });
    flash(msg, "success");
    loaders.releases();
    openRelease(out);
  } catch (e) {
    if (e.status === 401) return;
    flash(errorText(e), "danger");
    if (e.status === 409) loaders.releases();
  }
}

function openRelease(r) {
  const box = $("#release-detail");
  box.hidden = false;
  const rows = [["ผลิตภัณฑ์", r.product], ["เวอร์ชัน", el("span", { class: "bt-mono" }, r.version)], ["Channel", r.channel],
    ["สถานะ", badge(r.status)], ["เวอร์ชันต่ำสุดที่รองรับ", r.min_supported_version || "—"],
    ["สร้างเมื่อ", fmtDate(r.created_at)], ["เผยแพร่เมื่อ", fmtDate(r.published_at)],
    ...(r.withdrawn_reason ? [["เหตุผลที่ถอน", r.withdrawn_reason]] : [])];
  const acts = [];
  if (can("bt_admin") && r.status !== "withdrawn") {
    acts.push(btn("แก้ไข Release notes", async () => {
      const v = await ask(`แก้ไข ${r.product} ${r.version}`, [
        { name: "release_notes", label: "Release notes", type: "textarea", value: r.release_notes || "", maxlength: 5000, rows: 6 },
        { name: "min_supported_version", label: "เวอร์ชันต่ำสุดที่ยังรองรับ (เว้นว่าง = ไม่บังคับ)", value: r.min_supported_version || "", maxlength: 40 },
      ], "บันทึก");
      if (v) await releaseCall("PATCH", r, "", { release_notes: v.release_notes || null, min_supported_version: v.min_supported_version || null }, "บันทึกแล้ว");
    }, "secondary"));
    if (r.status === "draft") {
      acts.push(btn("ตั้งค่าไฟล์ตัวติดตั้ง", async () => {
        const v = await ask("ไฟล์ตัวติดตั้ง (แทนไฟล์เดิมของแพลตฟอร์มเดียวกัน)", fileFields());
        if (!v || !v.file_name) return;
        const files = [...r.files.filter((f) => f.platform !== v.platform), fileOf(v)];
        await releaseCall("PATCH", r, "", { files }, "บันทึกไฟล์แล้ว");
      }, "secondary"));
      acts.push(btn("เผยแพร่", async () => {
        const v = await ask(`เผยแพร่ ${r.product} ${r.version} (${r.channel})`, [], "เผยแพร่");
        if (v) await releaseCall("POST", r, "/publish", {}, "เผยแพร่แล้ว ลูกค้าเห็นในหน้าดาวน์โหลดและการตรวจอัปเดต");
      }));
    }
    if (r.status === "published") acts.push(btn("ถอนเวอร์ชันนี้", async () => {
      const v = await ask(`ถอน ${r.product} ${r.version}`, [{ name: "reason", label: "เหตุผล (บันทึกใน Audit Log)",
        type: "textarea", required: true }], "ถอนเวอร์ชัน", true);
      if (v && v.reason) await releaseCall("POST", r, "/withdraw", { reason: v.reason }, "ถอนเวอร์ชันแล้ว");
    }, "danger"));
  }
  box.replaceChildren(
    el("h2", { class: "bt-h3" }, `${r.product} ${r.version}`),
    el("dl", { class: "detail__grid" }, rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
    el("h3", { class: "bt-h4" }, "ไฟล์ตัวติดตั้ง"),
    table([{ label: "แพลตฟอร์ม", render: (f) => f.platform }, { label: "ไฟล์", render: (f) => f.file_name },
      { label: "SHA-256", render: (f) => el("span", { class: "bt-mono" }, f.sha256) },
      { label: "ขนาด", render: (f) => `${f.size.toLocaleString("th-TH")} byte` }], r.files, null, "ยังไม่มีไฟล์ (ต้องมีก่อนเผยแพร่)"),
    el("h3", { class: "bt-h4" }, "Release notes"),
    el("p", { class: "notes" }, r.release_notes || "—"),
    el("div", { class: "actions" }, acts),
  );
  box.scrollIntoView({ block: "nearest" });
}

// ------------------------------------------------------------------ support tickets (BT-06.01.09)

const TICKET_STATUS_TH = { open: "รอทีมงานตอบ", pending_customer: "รอลูกค้าตอบ", resolved: "แก้ไขแล้ว", closed: "ปิดแล้ว" };
const CATEGORY_TH = { license: "License", installation: "ติดตั้ง", bug: "ปัญหาการใช้งาน", question: "สอบถาม", other: "อื่นๆ" };

loaders.tickets = async () => {
  const box = $("#tickets-table");
  const form = document.querySelector('form[data-search="tickets"]');
  loading(box);
  let d;
  try { d = await api("GET", `/tickets?${formParams(form, "tickets")}`); } catch (e) { loadFailed(box, e, loaders.tickets); return; }
  box.replaceChildren(table([
    { label: "เลขที่", render: (t) => el("span", { class: "bt-mono" }, t.number) },
    { label: "หัวข้อ", render: (t) => t.subject },
    { label: "องค์กร", render: (t) => t.organization || "—" },
    { label: "ลูกค้า", render: (t) => (t.customer && t.customer.email) || "บัญชีปิดแล้ว" },
    { label: "สถานะ", render: (t) => el("span", { class: `bt-badge bt-badge--${STATUS_BADGE[t.status] || "neutral"}` }, TICKET_STATUS_TH[t.status]) },
    { label: "ความเร่งด่วน", render: (t) => badge(t.priority) },
    { label: "ผู้รับผิดชอบ", render: (t) => t.assignee || "—" },
    { label: "อัปเดตล่าสุด", render: (t) => fmtDate(t.updated_at) },
  ], d.items, (t) => openTicket(t.ticket_id), "ไม่มี Ticket ตามเงื่อนไขที่เลือก"), pager("tickets", d.total, loaders.tickets));
};

async function openTicket(id) {
  const box = $("#ticket-detail");
  box.hidden = false;
  loading(box);
  let t;
  try { t = await api("GET", `/tickets/${encodeURIComponent(id)}`); } catch (e) { loadFailed(box, e, () => openTicket(id)); return; }
  const assignee = t.handlers.find((h) => h.user_id === t.assignee_id);
  const rows = [["องค์กร", t.organization || "—"], ["ลูกค้า", t.customer && t.customer.email ? `${t.customer.name || ""} <${t.customer.email}>` : "บัญชีปิดแล้ว (ข้อมูลส่วนบุคคลถูกซ่อน)"],
    ["หมวด", CATEGORY_TH[t.category]], ["ผลิตภัณฑ์", t.product || "—"], ["สถานะ", TICKET_STATUS_TH[t.status]],
    ["ความเร่งด่วน", badge(t.priority)], ["ผู้รับผิดชอบ", assignee ? assignee.name : "—"], ["เปิดเมื่อ", fmtDate(t.created_at)]];
  const thread = el("ol", { class: "thread" }, t.messages.map((m) => el("li", { class: `thread__msg${m.internal ? " thread__msg--internal" : ""}${m.from === "support" ? " thread__msg--support" : ""}` },
    el("div", { class: "bt-caption" }, `${m.author} · ${fmtDate(m.created_at)}${m.internal ? " · บันทึกภายใน (ลูกค้าไม่เห็น)" : ""}`),
    el("p", { class: "notes" }, m.body))));
  const acts = [];
  if (can("bt_admin", "bt_support")) {
    const send = (internal) => async () => {
      const v = await ask(internal ? "บันทึกภายใน (ลูกค้าไม่เห็น)" : "ตอบลูกค้า", [{ name: "body", label: internal ? "บันทึก" :
        "ข้อความถึงลูกค้า (ลูกค้าได้อีเมลแจ้งเตือนพร้อมลิงก์ ไม่มีเนื้อหาในอีเมล)", type: "textarea", maxlength: 10000, rows: 6, required: true }],
        internal ? "บันทึก" : "ส่งคำตอบ");
      if (!v || !v.body) return;
      const key = crypto.randomUUID();
      const ok = await run(() => api("POST", `/tickets/${t.ticket_id}/messages`, { body: v.body, internal }, { "Idempotency-Key": key }),
        internal ? "บันทึกแล้ว" : "ส่งคำตอบแล้ว");
      if (ok) { openTicket(t.ticket_id); loaders.tickets(); }
    };
    const patch = async (body, msg) => {
      try {
        await api("PATCH", `/tickets/${t.ticket_id}`, { row_version: t.row_version, ...body });
        flash(msg, "success");
      } catch (e) {
        if (e.status === 401) return;
        flash(errorText(e), "danger");
      }
      openTicket(t.ticket_id); loaders.tickets();
    };
    if (t.status !== "closed") {
      acts.push(btn("ตอบลูกค้า", send(false)), btn("บันทึกภายใน", send(true), "secondary"));
      acts.push(btn("เปลี่ยนสถานะ / ความเร่งด่วน", async () => {
        const names = ["(ไม่มี)", ...t.handlers.map((h) => h.name)];
        const v = await ask(`จัดการ ${t.number}`, [
          { name: "status", label: "สถานะ", options: ["open", "pending_customer", "resolved", "closed"], value: t.status },
          { name: "priority", label: "ความเร่งด่วน", options: ["low", "normal", "high", "urgent"], value: t.priority },
          { name: "assignee", label: "ผู้รับผิดชอบ", options: names, value: assignee ? assignee.name : "(ไม่มี)" },
        ], "บันทึก");
        if (!v) return;
        const h = t.handlers.find((x) => x.name === v.assignee);
        const body = {};
        if (v.status !== t.status) body.status = v.status;
        if (v.priority !== t.priority) body.priority = v.priority;
        if ((h ? h.user_id : null) !== t.assignee_id) body.assignee_id = h ? h.user_id : null;
        if (!Object.keys(body).length) { flash("ไม่มีข้อมูลที่เปลี่ยนแปลง", "warning"); return; }
        await patch(body, "บันทึกแล้ว");
      }, "ghost"));
    } else {
      acts.push(btn("เปิด Ticket อีกครั้ง", () => patch({ status: "open" }, "เปิดอีกครั้งแล้ว"), "secondary"));
    }
  }
  box.replaceChildren(
    el("h2", { class: "bt-h3" }, `${t.number} · ${t.subject}`),
    el("dl", { class: "detail__grid" }, rows.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
    el("h3", { class: "bt-h4" }, "ข้อความ"), thread,
    el("div", { class: "actions" }, acts),
  );
  box.scrollIntoView({ block: "nearest" });
}

// ------------------------------------------------------------------ system status (BT-06.01.11)

const CHECK_TH = { database: "ฐานข้อมูล", migrations: "โครงสร้างฐานข้อมูล", signing_key: "กุญแจลงลายเซ็น", mail: "อีเมล", errors: "Error" };
const LEVEL = { ok: ["success", "✓", "ปกติ"], warning: ["warning", "!", "ควรตรวจ"], critical: ["danger", "✕", "วิกฤต"] };

function levelBadge(status) {
  const [kind, icon, label] = LEVEL[status] || LEVEL.warning;
  return el("span", { class: `bt-badge bt-badge--${kind}` }, `${icon} ${label}`);
}

loaders.system = async () => {
  const box = $("#system-view");
  loading(box);
  let d;
  try { d = await api("GET", "/system"); } catch (e) { loadFailed(box, e, loaders.system); return; }
  $("#system-checked").textContent = `ตรวจเมื่อ ${fmtDate(d.checked_at)} · รุ่น ${d.version} · ${d.environment}`;
  const r = d.requests;
  const num = (v, unit = "") => (v === null || v === undefined ? "—" : `${Number(v).toLocaleString("th-TH")}${unit}`);
  const tiles = [[`คำขอ ${r.window_minutes} นาทีล่าสุด`, num(r.window_requests)], ["Server error (5xx)", num(r.window_5xx)],
    ["เวลาตอบ p50", num(r.latency_ms_p50, " ms")], ["เวลาตอบ p95", num(r.latency_ms_p95, " ms")],
    ["ทำงานต่อเนื่อง (ชม.:นาที)", `${Math.floor(r.uptime_seconds / 3600)}:${String(Math.floor((r.uptime_seconds % 3600) / 60)).padStart(2, "0")}`],
    ["Ticket รอทีมงานตอบ", num(d.open_tickets)], ["เข้าสู่ระบบไม่สำเร็จ 24 ชม.", num(d.activity_24h.failed_logins)]];
  box.replaceChildren(
    el("div", { class: "system__overall" }, el("span", { class: "bt-h3" }, "ภาพรวม "), levelBadge(d.status)),
    el("ul", { class: "checks" }, d.checks.map((c) => el("li", { class: "bt-card check", dataset: { check: c.name, status: c.status } },
      el("div", { class: "check__head" }, el("strong", {}, CHECK_TH[c.name] || c.name), levelBadge(c.status)),
      el("p", { class: "bt-caption" }, c.message)))),
    el("div", { class: "stats" }, tiles.map(([label, v]) => el("div", { class: "bt-card stat" },
      el("div", { class: "bt-caption" }, label), el("div", { class: "stat__value" }, v)))),
  );
};
$("#system-refresh").addEventListener("click", () => loaders.system());

// ------------------------------------------------------------------ audit

loaders.audit = async () => {
  const form = document.querySelector('form[data-search="audit"]');
  const box = $("#audit-table");
  $("#audit-csv").href = `${API}/reports/audit.csv?${new URLSearchParams([...new FormData(form)].filter(([, v]) => v !== ""))}`;
  loading(box);
  let data;
  try { data = await api("GET", `/audit?${formParams(form, "audit")}`); } catch (e) { loadFailed(box, e, loaders.audit); return; }
  box.replaceChildren(table([
    { label: "เวลา", render: (r) => fmtDate(r.at) },
    { label: "ผู้ทำ", render: (r) => r.actor || "system / device" },
    { label: "Request", render: (r) => el("span", { class: "bt-mono" }, (r.request_id || "—").slice(0, 12)) },
    { label: "Action", render: (r) => el("span", { class: "bt-mono" }, r.action) },
    { label: "เป้าหมาย", render: (r) => el("span", { class: "bt-mono" }, `${r.target_type}:${r.target_id}`) },
    { label: "รายละเอียด", render: (r) => el("pre", { class: "json" }, JSON.stringify(r.detail, null, 1)) },
    { label: "IP", render: (r) => r.ip || "—" },
  ], data.items, null, "ไม่พบรายการตามเงื่อนไขที่เลือก"), pager("audit", data.total, loaders.audit));
};

// ------------------------------------------------------------------ staff (BT-06.01.04)

loaders.staff = async () => {
  const box = $("#staff-table");
  loading(box);
  let data;
  try {
    data = await api("GET", "/staff");
  } catch (e) {
    loadFailed(box, e, loaders.staff);
    return;
  }
  const roles = Object.keys(data.roles);
  box.replaceChildren(table([
    { label: "อีเมล", key: "email" }, { label: "ชื่อ", key: "name" },
    { label: "บทบาท", render: (u) => u.roles.join(", ") || "ไม่มีสิทธิ์" },
    { label: "Authenticator", render: (u) => (u.mfa_enrolled ? "ตั้งแล้ว" : "ยังไม่ตั้ง") },
    { label: "ใช้งานล่าสุด", render: (u) => fmtDate(u.last_seen_at) },
    { label: "", render: (u) => btn("เปลี่ยนบทบาท", () => editStaffRoles(u, roles), "secondary") },
  ], data.items, null, "ยังไม่มีบัญชีเจ้าหน้าที่"));
  $("#staff-matrix").replaceChildren(table(
    [{ label: "Permission", render: (r) => el("span", { class: "bt-mono" }, r.p) },
      ...roles.map((role) => ({ label: role, render: (r) => (r.roles.includes(role) ? "✓" : "–") }))],
    Object.entries(data.permissions).map(([p, rs]) => ({ p, roles: rs }))));
};

async function editStaffRoles(u, roles) {
  const v = await ask(`บทบาทของ ${u.email}`, roles.map((role) => ({ name: role, label: role,
    options: ["ไม่ให้", "ให้"], value: u.roles.includes(role) ? "ให้" : "ไม่ให้" })), "บันทึกบทบาท", true);
  if (!v) return;
  const next = roles.filter((role) => v[role] === "ให้");
  await run(() => api("PUT", `/staff/${encodeURIComponent(u.user_id)}/roles`, { roles: next, expected: u.roles }),
    "บันทึกบทบาทแล้ว");
  loaders.staff();  // success or 409: show what is stored now
}

// ------------------------------------------------------------------ products

loaders.products = async () => {
  const data = await run(() => api("GET", "/products"));
  if (!data) return;
  const blocks = [el("p", { class: "bt-caption" }, `Catalog version ${data.catalog_version}`)];
  for (const [product, editions] of Object.entries(data.products)) {
    const keys = [...new Set(Object.values(editions).flatMap((e) => Object.keys(e.entitlements)))].sort();
    const names = Object.keys(editions);
    blocks.push(el("h2", { class: "bt-h3" }, product), table(
      [{ label: "Feature", render: (r) => el("span", { class: "bt-mono" }, r.key) },
        ...names.map((n) => ({ label: `${n} (${editions[n].terms.join("/")})`,
          render: (r) => { const v = editions[n].entitlements[r.key]; return v === undefined ? "—" : v === -1 ? "unlimited" : v === true ? "✓" : v === false ? "✗" : v; } }))],
      keys.map((key) => ({ key }))));
  }
  $("#products-view").replaceChildren(...blocks);
};

$("#create-org").addEventListener("click", createOrganization);

// ------------------------------------------------------------------ start

(async () => {
  try {
    const me = await fetch(`${API}/me`, { credentials: "same-origin", headers: { Accept: "application/json" } });
    if (me.ok && state.csrf) showApp(await me.json());
    else showLogin();
  } catch {
    showLogin("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้");
  }
})();
