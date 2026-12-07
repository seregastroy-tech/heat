// HEAT push: напоминания по расписанию (вызывает pg_cron) и тестовое уведомление (вызывает сайт).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
let SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
try { const m = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); SK = m.default || Object.values(m)[0] as string || SK; } catch { /* старые ключи */ }
const db = createClient(URL_, SK, { auth: { persistSession: false } });

// ключи VAPID и секрет cron лежат в закрытой таблице push_config (доступ только у сервера).
// Ключи VAPID создаются здесь же при первом запуске, руками их никто не вводит.
let CFG: Record<string, string> | null = null;
async function cfg() {
  if (CFG) return CFG;
  const read = async () => Object.fromEntries(((await db.from("push_config").select("k,v")).data ?? []).map((r) => [r.k, r.v]));
  let c = await read();
  if (!c.vapid_pub || !c.vapid_priv) {
    const k = webpush.generateVAPIDKeys();
    await db.from("push_config").upsert([{ k: "vapid_pub", v: k.publicKey }, { k: "vapid_priv", v: k.privateKey }], { onConflict: "k", ignoreDuplicates: true });
    c = await read();
  }
  webpush.setVapidDetails("https://seregastroy-tech.github.io/heat/", c.vapid_pub, c.vapid_priv);
  return (CFG = c);
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function sendTo(userId: string, payload: Record<string, unknown>) {
  const { data: subs } = await db.from("push_subs").select("endpoint,p256dh,auth").eq("user_id", userId);
  let sent = 0;
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await db.from("push_subs").delete().eq("endpoint", s.endpoint).eq("user_id", userId);
    }
  }
  return sent;
}

// локальные дата, день недели (0 = пн) и минуты от полуночи в часовом поясе пользователя
function local(tz: string, at: Date) {
  let p: Intl.DateTimeFormatPart[];
  try { p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(at); }
  catch { return local("Asia/Makassar", at); }
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  const wd = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(g("weekday"));
  return { date: `${g("year")}-${g("month")}-${g("day")}`, wd, min: +g("hour") * 60 + +g("minute") };
}

type Item = { id: string; title: string; body?: string; times: string[]; days: number[]; on: boolean; every?: number; tab?: string };

async function runSchedule() {
  const now = new Date();
  const { data: rows } = await db.from("reminder_settings").select("user_id,tz,items");
  let sent = 0;
  for (const r of rows ?? []) {
    const L = local(r.tz || "Asia/Makassar", now);
    for (const it of (r.items as Item[]) ?? []) {
      if (!it.on || !Array.isArray(it.times) || !Array.isArray(it.days) || !it.days.includes(L.wd)) continue;
      if (it.every && it.every > 1) { // раз в N недель: считаем от 5 января 2026 (понедельник)
        const wk = Math.floor((Date.parse(L.date) - Date.parse("2026-01-05")) / 6048e5);
        if (((wk % it.every) + it.every) % it.every !== 0) continue;
      }
      for (const t of it.times) {
        const m = /^(\d{1,2}):(\d{2})$/.exec(t); if (!m) continue;
        const diff = L.min - (+m[1] * 60 + +m[2]);
        if (diff < 0 || diff >= 15) continue; // окно 15 минут: cron раз в 5 минут
        const key = `${it.id}|${L.date}|${t}`;
        const { data: ins } = await db.from("push_sent").upsert({ user_id: r.user_id, key }, { onConflict: "user_id,key", ignoreDuplicates: true }).select("key");
        if (!ins || !ins.length) continue; // уже отправляли
        sent += await sendTo(r.user_id, { title: it.title, body: it.body || "", tag: it.id, url: "./#" + (it.tab || "train") });
      }
    }
  }
  // чистим старые отметки
  await db.from("push_sent").delete().lt("sent_at", new Date(Date.now() - 3 * 864e5).toISOString());
  return sent;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const c = await cfg();
    if (req.method === "GET") return json({ publicKey: c.vapid_pub });
    const cs = req.headers.get("x-cron-secret");
    if (cs && c.cron && cs === c.cron) return json({ sent: await runSchedule() });
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u, error } = await db.auth.getUser(token);
    if (error || !u.user) return json({ error: "unauthorized" }, 401);
    const sent = await sendTo(u.user.id, { title: "HEAT 🔥", body: "Уведомления работают. Так будут приходить напоминания.", tag: "test", url: "./#remind" });
    return json({ sent });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
