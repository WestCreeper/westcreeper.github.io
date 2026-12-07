import { body, fail, json } from "./http.mjs";

const visitorIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export async function siteStats(request, env) {
  const totals = env.DB.prepare(
    "SELECT page_views AS pageViews, unique_visitors AS uniqueVisitors, since FROM site_stats WHERE id = 1",
  );
  if (request.method === "GET") return json(await totals.first());
  if (request.method !== "POST") fail(405, "不支持此操作。");

  if (!env.SITE_STATS_LIMITER) fail(503, "访问统计暂不可用。");
  const limited = await env.SITE_STATS_LIMITER.limit({
    key: request.headers.get("CF-Connecting-IP") || "unknown",
  });
  if (!limited.success) fail(429, "访问统计请求过于频繁。");

  const { visitorId } = await body(request);
  if (visitorId !== null && (typeof visitorId !== "string" || !visitorIdPattern.test(visitorId)))
    fail(400, "访客标识无效。");

  const statements = [env.DB.prepare(`UPDATE site_stats
    SET page_views = page_views + 1, since = COALESCE(since, date('now', '+8 hours'))
    WHERE id = 1`)];
  if (visitorId !== null) {
    statements.push(env.DB.prepare(
      "INSERT INTO site_stat_visitors (visitor_id) VALUES (?) ON CONFLICT (visitor_id) DO NOTHING",
    ).bind(visitorId));
  }
  const results = await env.DB.batch([...statements, totals]);
  return json(results.at(-1).results[0]);
}
