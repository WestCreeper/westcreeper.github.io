import { body, fail, json, number, text } from "./http.mjs";

const pageSize = 20;
const endpoint = "/api/admin/sponsors";
const publicFields = "name,date,amount_cents,message";
const adminFields = `id,${publicFields},revision,deleted_at`;

function validDate(value) {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function record(data) {
  const { date, amount } = data;
  if (!validDate(date)) fail(400, "请填写有效的赞助日期。");
  if (typeof amount !== "string" || !/^\d{1,7}(?:\.\d{1,2})?$/.test(amount))
    fail(400, "金额须大于 0 元，最多保留两位小数。");
  const [yuan, cents = ""] = amount.split(".");
  const amountCents = Number(yuan) * 100 + Number(cents.padEnd(2, "0"));
  if (!amountCents) fail(400, "金额须大于 0 元。");
  return [text(data.name, 1, 80, "公开昵称"), date, amountCents, text(data.message ?? "", 0, 1000, "公开留言")];
}

function display({ amount_cents: cents, ...item }) {
  const amount = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
  return { ...item, amount };
}

export async function publicSponsors(request, db) {
  if (request.method !== "GET") fail(405, "不支持此操作。");
  const { results } = await db.prepare(
    `SELECT ${publicFields} FROM sponsors WHERE deleted_at IS NULL ORDER BY date DESC,id DESC`,
  ).all();
  return json({ items: results.map(display) });
}

async function list(db, params) {
  const state = params.get("state") || "active";
  if (state !== "active" && state !== "deleted") fail(400, "记录状态无效。");
  const query = text(params.get("q") ?? "", 0, 100, "关键词");
  const clauses = [state === "deleted" ? "deleted_at IS NOT NULL" : "deleted_at IS NULL"];
  const bindings = [];
  if (query) {
    clauses.push("(instr(lower(name),lower(?))>0 OR instr(date,?)>0 OR instr(lower(message),lower(?))>0)");
    bindings.push(query, query, query);
  }
  const before = params.get("before");
  if (before) {
    const [date, rawId, ...extra] = before.split(":");
    if (!validDate(date) || !rawId || extra.length) fail(400, "分页位置无效。");
    clauses.push("(date,id)<(?,?)");
    bindings.push(date, number(rawId));
  }
  const { results } = await db.prepare(
    `SELECT ${adminFields} FROM sponsors WHERE ${clauses.join(" AND ")} ORDER BY date DESC,id DESC LIMIT ?`,
  ).bind(...bindings, pageSize + 1).all();
  const items = results.slice(0, pageSize);
  const last = items.at(-1);
  return json({ items: items.map(display), next: results.length > pageSize ? `${last.date}:${last.id}` : null });
}

async function create(db, data, email) {
  const key = data.create_key;
  if (typeof key !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key))
    fail(400, "请重新打开新增表单后提交。");
  const fields = record(data);
  const { meta } = await db.prepare(
    "INSERT INTO sponsors (name,date,amount_cents,message,create_key,updated_by) VALUES (?,?,?,?,?,?) ON CONFLICT(create_key) DO NOTHING",
  ).bind(...fields, key, email).run();
  if (!meta.changes) {
    const existing = await db.prepare(`SELECT ${adminFields} FROM sponsors WHERE create_key=?`).bind(key).first();
    if (!existing || existing.deleted_at !== null || [existing.name, existing.date, existing.amount_cents, existing.message].some((value, i) => value !== fields[i]))
      fail(409, "此新增请求已处理。请刷新名单核对原记录。");
    return json({ message: "这笔赞助已保存。" });
  }
  return json({ message: "已新增赞助记录。" }, 201);
}

async function change(db, id, data, email) {
  const revision = number(data.expected_revision);
  if (!revision) fail(400, "请刷新记录后再操作。");
  const { action } = data;
  if (!["edit", "delete", "restore"].includes(action)) fail(400, "操作无效。");
  const active = action === "restore" ? "deleted_at IS NOT NULL" : "deleted_at IS NULL";
  const assignment = {
    edit: "name=?,date=?,amount_cents=?,message=?",
    delete: "deleted_at=unixepoch()",
    restore: "deleted_at=NULL",
  }[action];
  const values = action === "edit" ? record(data) : [];
  const { meta } = await db.prepare(
    `UPDATE sponsors SET ${assignment},revision=revision+1,updated_by=?,updated_at=unixepoch() WHERE id=? AND revision=? AND ${active}`,
  ).bind(...values, email, id, revision).run();
  if (!meta.changes) fail(409, "记录已变更或移除，请刷新后重试。");
  return json({ message: { edit: "已更新赞助记录。", delete: "已从公开名单移除。", restore: "已恢复到公开名单。" }[action] });
}

export async function sponsorsAdmin(request, db, url, email) {
  if (url.pathname === endpoint) {
    if (request.method === "GET") return list(db, url.searchParams);
    if (request.method === "POST") return create(db, await body(request), email);
    fail(405, "不支持此操作。");
  }
  const match = url.pathname.match(/^\/api\/admin\/sponsors\/(\d+)$/);
  if (!match) fail(404, "页面不存在。");
  if (request.method !== "POST") fail(405, "不支持此操作。");
  return change(db, number(match[1]), await body(request), email);
}
