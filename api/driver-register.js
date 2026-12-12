import crypto from "crypto";
import { promisify } from "util";

const scrypt = promisify(crypto.scrypt);
const PHONE_RE = /^\+7\d{10}$/;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const BUCKET = "driver-cars";
const OTP_TTL_MINUTES = 5;
const RESEND_SECONDS = 60;

function normalizePhone(raw) {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("8")) digits = "7" + digits.slice(1);
  if (digits.length === 10) digits = "7" + digits;
  return "+" + digits;
}

function parseBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  try { return JSON.parse(req.body || "{}"); } catch { return {}; }
}

function config() {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Vercel-де SUPABASE_URL және SUPABASE_SERVICE_ROLE_KEY орнатылуы керек.");
  return { url, key, headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" } };
}

async function responseJson(r) {
  const t = await r.text();
  try { return t ? JSON.parse(t) : {}; } catch { return { message: t }; }
}

async function mobizonSend(phone, code) {
  const apiKey = process.env.MOBIZON_API_KEY;
  if (!apiKey) throw new Error("Vercel-де MOBIZON_API_KEY табылмады.");
  const form = new URLSearchParams({
    apiKey,
    recipient: phone.replace(/\D/g, ""),
    text: `TULPAR TAXI: растау коды ${code}. Кодты ешкімге бермеңіз.`
  });
  const r = await fetch("https://api.mobizon.kz/service/Message/SendSmsMessage", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form
  });
  const data = await responseJson(r);
  if (!r.ok || Number(data.code) !== 0) {
    console.error("Mobizon error:", data);
    throw new Error(`Mobizon SMS жібермеді: ${data.message || data.data?.message || `HTTP ${r.status}`}`);
  }
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${key.toString("hex")}`;
}

async function driverByPhone(c, phone) {
  const r = await fetch(`${c.url}/rest/v1/drivers?phone=eq.${encodeURIComponent(phone)}&select=id,status&limit=1`, { headers: c.headers });
  if (!r.ok) throw new Error("Жүргізуші деректерін тексеру қатесі.");
  const rows = await responseJson(r);
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function sendSmsCode(res, c, body) {
  const phone = normalizePhone(body.phone);
  if (!PHONE_RE.test(phone)) return res.status(400).json({ success: false, message: "Телефон нөмірін +7XXXXXXXXXX форматында енгізіңіз." });
  const existing = await driverByPhone(c, phone);
  if (existing) return res.status(409).json({ success: false, message: "Бұл телефон нөмірі бұрын тіркелген немесе өтінімде тұр." });

  const recent = await fetch(`${c.url}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(phone)}&select=created_at&order=created_at.desc&limit=1`, { headers: c.headers });
  if (!recent.ok) throw new Error("Supabase sms_codes кестесін оқу мүмкін болмады.");
  const recentRows = await responseJson(recent);
  if (Array.isArray(recentRows) && recentRows[0]?.created_at) {
    const elapsed = Date.now() - new Date(recentRows[0].created_at).getTime();
    if (elapsed >= 0 && elapsed < RESEND_SECONDS * 1000) {
      return res.status(429).json({ success: false, message: `Қайта код алу үшін ${Math.ceil((RESEND_SECONDS * 1000 - elapsed) / 1000)} секунд күтіңіз.` });
    }
  }

  const code = String(crypto.randomInt(1000, 10000));
  const expires_at = new Date(Date.now() + OTP_TTL_MINUTES * 60000).toISOString();
  const del = await fetch(`${c.url}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(phone)}`, { method: "DELETE", headers: c.headers });
  if (!del.ok) throw new Error("Бұрынғы SMS кодын өшіру қатесі.");
  const save = await fetch(`${c.url}/rest/v1/sms_codes`, {
    method: "POST", headers: { ...c.headers, Prefer: "return=minimal" },
    body: JSON.stringify({ phone, code, expires_at })
  });
  if (!save.ok) { console.error("sms_codes insert:", await save.text()); throw new Error("SMS кодын Supabase-ке сақтау мүмкін болмады."); }
  try {
    await mobizonSend(phone, code);
  } catch (e) {
    await fetch(`${c.url}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(phone)}`, { method: "DELETE", headers: c.headers });
    throw e;
  }
  return res.status(200).json({ success: true, message: `Растау коды ${phone} нөміріне жіберілді. Код 5 минут жарамды.` });
}

function imageBuffer(data, title, required = false) {
  if (!data) {
    if (required) throw new Error(`${title} суретін жүктеңіз.`);
    return null;
  }
  const m = typeof data === "string" && data.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) throw new Error(`${title}: JPG, PNG немесе WEBP суретін таңдаңыз.`);
  const b = Buffer.from(m[2], "base64");
  if (!b.length || b.length > MAX_IMAGE_BYTES) throw new Error(`${title}: сурет көлемі 2 МБ-тан аспауы керек.`);
  return b;
}

async function upload(c, buffer, suffix) {
  if (!buffer) return null;
  const path = `${crypto.randomUUID()}-${suffix}.jpg`;
  const r = await fetch(`${c.url}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: { apikey: c.key, Authorization: `Bearer ${c.key}`, "Content-Type": "image/jpeg", "x-upsert": "false" },
    body: buffer
  });
  if (!r.ok) { console.error("Storage upload:", await r.text()); throw new Error(`Құжатты Storage-қа сақтау мүмкін болмады: ${suffix}.`); }
  return path;
}

async function cleanup(c, paths) {
  await Promise.allSettled(paths.map(path => fetch(`${c.url}/storage/v1/object/${BUCKET}/${path}`, {
    method: "DELETE", headers: { apikey: c.key, Authorization: `Bearer ${c.key}` }
  })));
}

async function register(res, c, body) {
  const full_name = String(body.full_name || "").trim();
  const phone = normalizePhone(body.phone);
  const code = String(body.code || "").trim();
  const password = String(body.password || "");
  if (full_name.length < 3) return res.status(400).json({ success: false, message: "Аты-жөніңізді толық жазыңыз." });
  if (!PHONE_RE.test(phone)) return res.status(400).json({ success: false, message: "Телефон нөмірі дұрыс емес." });
  if (!/^\d{4}$/.test(code)) return res.status(400).json({ success: false, message: "SMS код 4 саннан тұруы керек." });
  if (password.length < 6) return res.status(400).json({ success: false, message: "Құпиясөз кемінде 6 таңба болуы керек." });
  if (await driverByPhone(c, phone)) return res.status(409).json({ success: false, message: "Бұл телефон нөмірі бұрын тіркелген." });

  const vr = await fetch(`${c.url}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(phone)}&code=eq.${encodeURIComponent(code)}&select=id,expires_at&order=created_at.desc&limit=1`, { headers: c.headers });
  if (!vr.ok) throw new Error("SMS кодын тексеру қатесі.");
  const rows = await responseJson(vr);
  const otp = Array.isArray(rows) ? rows[0] : null;
  if (!otp) return res.status(400).json({ success: false, message: "SMS код қате." });
  if (new Date(otp.expires_at).getTime() < Date.now()) {
    await fetch(`${c.url}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(phone)}`, { method: "DELETE", headers: c.headers });
    return res.status(400).json({ success: false, message: "SMS кодтың уақыты өтті. Жаңа код алыңыз." });
  }

  const year = body.car_year ? Number(body.car_year) : null;
  if (year !== null && (!Number.isInteger(year) || year < 1950 || year > new Date().getFullYear() + 1)) return res.status(400).json({ success: false, message: "Көлік жылы дұрыс емес." });
  const docs = [
    ["selfie_path", "selfie", body.selfie_base64, "Жеке фото", true],
    ["id_card_front_path", "id-front", body.id_front_base64, "Жеке куәлік немесе паспорттың негізгі беті", true],
    ["driver_license_path", "license", body.license_base64, "Жүргізуші куәлігі", true],
    ["id_card_back_path", "id-back", body.id_back_base64, "Жеке куәліктің артқы беті", false],
    ["car_photo_path", "car", body.car_photo_base64, "Көлік фотосы", false]
  ].map(([column, suffix, data, title, required]) => ({ column, suffix, buffer: imageBuffer(data, title, required) }));

  const uploaded = [];
  try {
    const paths = {};
    for (const doc of docs) {
      paths[doc.column] = await upload(c, doc.buffer, doc.suffix);
      if (paths[doc.column]) uploaded.push(paths[doc.column]);
    }
    const password_hash = await hashPassword(password);
    const record = {
      full_name, phone, password_hash,
      car_brand: String(body.car_brand || "").trim() || null,
      car_model: String(body.car_model || "").trim() || null,
      car_year: year,
      car_number: String(body.car_number || "").replace(/\s+/g, "").toUpperCase() || null,
      car_class: String(body.car_class || "economy"),
      selfie_path: paths.selfie_path,
      id_card_front_path: paths.id_card_front_path,
      id_card_back_path: paths.id_card_back_path,
      driver_license_path: paths.driver_license_path,
      car_photo_path: paths.car_photo_path,
      is_online: false, is_blocked: false, status: "pending"
    };
    const ins = await fetch(`${c.url}/rest/v1/drivers`, {
      method: "POST", headers: { ...c.headers, Prefer: "return=representation" }, body: JSON.stringify(record)
    });
    if (!ins.ok) {
      const err = await ins.text(); console.error("drivers insert:", err);
      if (ins.status === 409 || /duplicate key|unique constraint/i.test(err)) return res.status(409).json({ success: false, message: "Бұл телефон нөмірі бұрын тіркелген." });
      throw new Error("Өтінім Supabase-ке сақталмады. drivers кестесінің бағандарын тексеріңіз.");
    }
    await fetch(`${c.url}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(phone)}`, { method: "DELETE", headers: c.headers });
    return res.status(201).json({ success: true, status: "pending", message: "Өтініміңіз қабылданды! Әкімші құжаттарды тексерген соң хабар береді." });
  } catch (e) {
    await cleanup(c, uploaded);
    throw e;
  }
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "POST") return res.status(405).json({ success: false, message: "Тек POST сұранысы қабылданады." });
  const body = parseBody(req);
  const action = req.query?.action || body.action;
  try {
    const c = config();
    if (action === "send_sms") return await sendSmsCode(res, c, body);
    if (action === "register") return await register(res, c, body);
    return res.status(400).json({ success: false, message: "Белгісіз әрекет." });
  } catch (e) {
    console.error("Driver registration API:", e);
    return res.status(500).json({ success: false, message: e.message || "Сервер қатесі." });
  }
}
