import crypto from "crypto";
import { promisify } from "util";

const scrypt = promisify(crypto.scrypt);

function normalizePhone(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("8")) digits = "7" + digits.slice(1);
  if (digits.length === 10) digits = "7" + digits;
  return "+" + digits.slice(-11);
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ success: false, message: "Тек POST" });
  
  // Бұл файл енді екі әрекетті де қабылдайды: send_sms және register
  const action = req.query?.action || "register";
  const URL = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

  if (!URL || !KEY) return res.status(500).json({ success: false, message: "Сервер баптауы жоқ" });

  // ==========================================
  // 1. SMS КОД ЖІБЕРУ
  // ==========================================
  if (action === "send_sms") {
    const { phone } = req.body || {};
    if (!phone) return res.status(400).json({ success: false, message: "Телефон нөмірі қажет" });

    const cleanPhone = normalizePhone(phone);

    // Бұл нөмір бұрын тіркелген бе?
    const checkRes = await fetch(`${URL}/rest/v1/drivers?phone=eq.${encodeURIComponent(cleanPhone)}&select=id`, { headers });
    const existing = await checkRes.json();
    if (existing.length > 0) {
      return res.status(409).json({ success: false, message: "Бұл нөмір бұрын тіркелген! Тікелей кіріңіз." });
    }

    // Код жасау
    const code = Math.floor(1000 + Math.random() * 9000).toString();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    // Кодты сақтау (sms_codes кестесіне)
    const dbRes = await fetch(`${URL}/rest/v1/sms_codes`, {
      method: "POST",
      headers: { ...headers, Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({ phone: cleanPhone, code: code, expires_at: expiresAt })
    });

    if (!dbRes.ok) {
      console.error("SMS_CODE_ERROR:", await dbRes.text());
      return res.status(500).json({ success: false, message: "Кодты сақтау мүмкін болмады" });
    }

    // ★ НАҚТЫ SMS ЖІБЕРУ ОРНЫ ★
    console.log(`[SMS ТЕСТ] ${cleanPhone} нөміріне код: ${code}`);

    return res.status(200).json({ success: true, message: "SMS код жіберілді" });
  }

  // ==========================================
  // 2. ТІРКЕЛУДІ АЯҚТАУ
  // ==========================================
  if (action === "register" || !action) {
    const { full_name, phone, code, password } = req.body || {};

    if (!full_name || !phone || !code || !password) {
      return res.status(400).json({ success: false, message: "Барлық өрістерді толтырыңыз!" });
    }
    if (password.length < 4) {
      return res.status(400).json({ success: false, message: "Құпиясөз кемінде 4 таңба болуы керек!" });
    }

    const cleanPhone = normalizePhone(phone);

    // 1. Кодты тексеру
    const codeRes = await fetch(`${URL}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(cleanPhone)}&code=eq.${code}&select=*`, { headers });
    const codes = await codeRes.json();

    if (codes.length === 0) return res.status(400).json({ success: false, message: "SMS код қате!" });
    if (new Date(codes[0].expires_at) < new Date()) return res.status(400).json({ success: false, message: "Кодтың уақыты өтті!" });

    // 2. Пайдаланушыны сақтау
    const passwordHash = await hashPassword(password);
    
    const insertRes = await fetch(`${URL}/rest/v1/drivers`, {
      method: "POST",
      headers: headers,
      body: JSON.stringify({
        full_name: full_name, 
        phone: cleanPhone,
        password_hash: passwordHash,
        is_online: false,
        is_blocked: false
      })
    });

    if (!insertRes.ok) {
      const errText = await insertRes.text();
      console.error("REGISTER_ERROR:", errText);
      return res.status(500).json({ success: false, message: "Дерекқорға жазу кезінде қате кетті" });
    }

    // 3. Кодты өшіру
    await fetch(`${URL}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(cleanPhone)}`, { method: "DELETE", headers: headers });

    return res.status(201).json({ success: true, message: "Сәтті тіркелдіңіз!" });
  }

  return res.status(400).json({ success: false, message: "Белгісіз әрекет" });
}
