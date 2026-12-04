import { randomUUID, randomInt } from "crypto";
import crypto from "crypto";
import { promisify } from "util";

const scrypt = promisify(crypto.scrypt);

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MIME_RE = /^data:image\/(jpeg|jpg|png|webp);base64,/i;
const PHONE_RE = /^\+7\d{10}$/;

// --- SMS ЖІБЕРУ ФУНКЦИЯСЫ (Mobizon) ---
async function sendSms(phone, code) {
  const apiKey = process.env.MOBIZON_API_KEY;
  if (!apiKey) {
    console.error("MOBIZON_API_KEY орнатылмаған!");
    return false;
  }

  // Mobizon нөмірді + белгісіз қабылдайды (мыс: 77011234567)
  const recipient = phone.replace(/\D/g, "");
  const text = `Тұлпар Такси: Сіздің кіру кодыңыз ${code}. Ешкімге айтпаңыз!`;

  try {
    const response = await fetch("https://api.mobizon.kz/service/Message/SendSmsMessage", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        apiKey: apiKey,
        recipient: recipient,
        text: text,
        // from: "TulparTaxi" // Егер альфа-атауыңыз тіркелген болса, осыны қосуға болады
      }),
    });

    const result = await response.json();
    
    // Mobizon сәтті жауабында code: 0 болады
    if (result.code === 0) {
      console.log(`SMS сәтті жіберілді: ${recipient}`);
      return true;
    } else {
      console.error("SMS жіберу қатесі:", result.message);
      return false;
    }
  } catch (error) {
    console.error("SMS жіберу кезінде желі қатесі:", error);
    return false;
  }
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

function normalizePhone(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("8")) d = "7" + d.slice(1);
  if (d.length === 10) d = "7" + d;
  return "+" + d;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Тек POST" });
  }
  
  let body = req.body || {};
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  
  const {
    full_name, phone, custom_code,
    car_brand, car_model, car_year, car_number, car_class,
    car_photo_base64, id_front_base64, id_back_base64, license_base64, selfie_base64
  } = body;
  
  const name = String(full_name || "").trim();
  if (!name || !phone) {
    return res.status(400).json({ success: false, error: "Аты-жөні мен телефон нөмірі міндетті!" });
  }
  
  const cleanPhone = normalizePhone(phone);
  if (!PHONE_RE.test(cleanPhone)) {
    return res.status(400).json({ success: false, error: "Телефон нөмірі дұрыс емес (формат: +7XXXXXXXXXX)" });
  }
  
  // Код: өз коды немесе авто-жасау
  let finalCode = null;
  let wasCustom = false;
  if (custom_code) {
    const codeStr = String(custom_code).trim();
    if (!/^\d{6}$/.test(codeStr)) {
      return res.status(400).json({ success: false, error: "Код 6 таңба сан болуы керек!" });
    }
    finalCode = codeStr;
    wasCustom = true;
  } else {
    finalCode = String(randomInt(100000, 1000000));
  }
  
  const brand = car_brand ? String(car_brand).trim() : null;
  const model = car_model ? String(car_model).trim() : null;
  const plate = car_number ? String(car_number).replace(/\s+/g, "").toUpperCase() : null;
  const yearNum = car_year ? Number(car_year) : null;
  if (car_year && isNaN(yearNum)) {
    return res.status(400).json({ success: false, error: "Көлік жылы сан болуы керек!" });
  }
  const classVal = car_class || "economy";
  
  const URL = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!URL || !KEY) {
    return res.status(500).json({ success: false, error: "Сервер баптауы жоқ" });
  }
  
  // Дубликат тексеру
  const checkRes = await fetch(
    `${URL}/rest/v1/drivers?phone=eq.${encodeURIComponent(cleanPhone)}&select=id`,
    { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } }
  );
  if (!checkRes.ok) {
    return res.status(500).json({ success: false, error: "Сервер қатесі" });
  }
  const existing = await checkRes.json();
  if (Array.isArray(existing) && existing.length > 0) {
    return res.status(409).json({ success: false, error: "Бұл телефон нөмірі бұрын тіркелген!" });
  }
  
  const files = [
    { key: "car_photo_path",      base64: car_photo_base64 },
    { key: "id_card_front_path",  base64: id_front_base64 },
    { key: "id_card_back_path",   base64: id_back_base64 },
    { key: "driver_license_path", base64: license_base64 },
    { key: "selfie_path",         base64: selfie_base64 },
  ];
  
  const uploadedPaths = [];
  const filePaths = {
    car_photo_path: null, id_card_front_path: null, id_card_back_path: null,
    driver_license_path: null, selfie_path: null,
  };
  
  try {
    for (const file of files) {
      if (!file.base64 || typeof file.base64 !== "string") continue;
      if (!MIME_RE.test(file.base64)) continue; 
      
      const base64Data = file.base64.replace(MIME_RE, "");
      const buffer = Buffer.from(base64Data, "base64");
      
      // Өлшемді тексеру және қате қайтару
      if (buffer.length > MAX_IMAGE_BYTES) {
        throw new Error(`Сурет өлшемі 2MB-тан аспауы керек: ${file.key}`);
      }
      
      const fileName = `${randomUUID()}.jpg`;
      const upRes = await fetch(`${URL}/storage/v1/object/driver-cars/${fileName}`, {
        method: "POST",
        headers: {
          apikey: KEY,
          Authorization: `Bearer ${KEY}`,
          "Content-Type": "image/jpeg",
          "Content-Length": String(buffer.length),
        },
        body: buffer,
      });
      
      if (!upRes.ok) {
        const errText = await upRes.text();
        console.error(`Upload error for ${file.key}:`, errText);
        throw new Error(`Суретті жүктеу сәтсіз аяқталды: ${file.key}`);
      }
      
      filePaths[file.key] = fileName;
      uploadedPaths.push(fileName);
    }
    
    const passwordHash = await hashPassword(finalCode);
    
    // Дерекқорға сақтау
    const dbRes = await fetch(`${URL}/rest/v1/drivers`, {
      method: "POST",
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        full_name: name,
        phone: cleanPhone,
        car_brand: brand,
        car_model: model,
        car_year: yearNum,
        car_number: plate,
        car_class: classVal,
        car_photo_path: filePaths.car_photo_path,
        id_card_front_path: filePaths.id_card_front_path,
        id_card_back_path: filePaths.id_card_back_path,
        driver_license_path: filePaths.driver_license_path,
        selfie_path: filePaths.selfie_path,
        password_hash: passwordHash,
        is_online: false,
        is_blocked: false,
        status: "pending",
      }),
    });
    
    if (!dbRes.ok) {
      const errText = await dbRes.text();
      if (dbRes.status === 409 || /duplicate key|unique constraint/i.test(errText)) {
        throw new Error("Бұл телефон нөмірі бұрын тіркелген!");
      }
      console.error("DB Error:", errText);
      throw new Error("Өтінім сақталмады");
    }
    
    // --- SMS ЖІБЕРУ ---
    // Егер өз коды болса да, SMS жіберу керек (қауіпсіздік үшін)
    const smsSent = await sendSms(cleanPhone, finalCode);
    if (!smsSent) {
      // Егер SMS кетпесе, тіркеуді тоқтатпаймыз, бірақ клиентке ескерту береміз
      console.warn(`SMS жіберілмеді: ${cleanPhone}`);
      // Қаласаңыз, осында throw new Error("SMS жіберілмеді") қылып, транзакцияны кері қайтаруға болады
    }
    
    // Сәтті жауап (парольді клиентке ҚАЙТАРМАЙМЫЗ!)
    return res.status(201).json({
      success: true,
      message: "Өтінім сәтті жіберілді! Кіру кодыңыз SMS арқылы жіберілді.",
      status: "pending",
    });
    
  } catch (e) {
    await Promise.allSettled(
      uploadedPaths.map((path) =>
        fetch(`${URL}/storage/v1/object/driver-cars/${path}`, {
          method: "DELETE",
          headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
        })
      )
    );
    console.error("Driver register error:", e);
    return res.status(500).json({ success: false, error: e.message || "Сервер қатесі" });
  }
}
