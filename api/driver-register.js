import { randomUUID } from "crypto";
import crypto from "crypto";
import { promisify } from "util";

const scrypt = promisify(crypto.scrypt);

// Парольді хэштеу функциясы
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ success: false, error: "Тек POST" });
  
  const { 
    full_name, phone, car_brand, car_model, car_year, car_number, car_class, 
    car_photo_base64, id_front_base64, id_back_base64, license_base64, selfie_base64 
  } = req.body || {};
  
  // Тек аты, телефон, көлік маркасы, моделі және нөмірі міндетті
  if (!full_name || !phone || !car_brand || !car_model || !car_number) {
    return res.status(400).json({ success: false, error: "Аты-жөні, телефон және көлік мәліметтері міндетті!" });
  }

  const URL = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!URL || !KEY) return res.status(500).json({ success: false, error: "Сервер баптауы жоқ" });

  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("8")) digits = "7" + digits.slice(1);
  if (digits.length === 10) digits = "7" + digits;
  const cleanPhone = "+" + digits.slice(-11);

  // 1. Бұл нөмір бұрын тіркелген бе, тексереміз
  const checkRes = await fetch(`${URL}/rest/v1/drivers?phone=eq.${encodeURIComponent(cleanPhone)}&select=id`, { 
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } 
  });
  const existing = await checkRes.json();
  if (existing.length > 0) {
    return res.status(409).json({ success: false, error: "Бұл телефон нөмірі бұрын тіркелген!" });
  }

  // 2. Суреттерді дайындау (тек бар болса)
  const files = [
    { key: 'car_photo_path', base64: car_photo_base64 },
    { key: 'id_card_front_path', base64: id_front_base64 },
    { key: 'id_card_back_path', base64: id_back_base64 },
    { key: 'driver_license_path', base64: license_base64 },
    { key: 'selfie_path', base64: selfie_base64 }
  ];

  const uploadedPaths = [];
  const filePaths = {
    car_photo_path: null, id_card_front_path: null, id_card_back_path: null, 
    driver_license_path: null, selfie_path: null
  };

  try {
    // Тек бар болған суреттерді жүктеу
    for (const file of files) {
      if (file.base64) {
        const base64Data = file.base64.replace(/^data:image\/\w+;base64,/, "");
        const buffer = Buffer.from(base64Data, "base64");
        const fileName = `${randomUUID()}.jpg`;
        
        const upRes = await fetch(`${URL}/storage/v1/object/driver-cars/${fileName}`, {
          method: "POST", 
          headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "image/jpeg" }, 
          body: buffer
        });
        
        if (upRes.ok) {
          filePaths[file.key] = fileName;
          uploadedPaths.push(fileName);
        }
      }
    }

    // 3. Автоматты түрде 6 таңбалы пароль жасаймыз
    const generatedPassword = Math.floor(100000 + Math.random() * 900000).toString();
    const passwordHash = await hashPassword(generatedPassword);

    // 4. Дерекқорға (drivers кестесіне) сақтау
    const dbRes = await fetch(`${URL}/rest/v1/drivers`, {
      method: "POST", 
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ 
        full_name, 
        phone: cleanPhone,
        car_brand, car_model, car_year: car_year ? Number(car_year) : null, 
        car_number: car_number.toUpperCase(), car_class, 
        car_photo_path: filePaths.car_photo_path,
        id_card_front_path: filePaths.id_card_front_path,
        id_card_back_path: filePaths.id_card_back_path,
        driver_license_path: filePaths.driver_license_path,
        selfie_path: filePaths.selfie_path,
        password_hash: passwordHash, // Парольді хэштеп сақтаймыз
        is_online: false,
        is_blocked: false,
        status: "active" // Әзірге автоматты түрде активті қыламыз
      })
    });
    
    if (!dbRes.ok) {
      const errText = await dbRes.text();
      console.error("DB Error:", errText);
      throw new Error("Өтінім сақталмады");
    }

    // 5. Парольді экранға қайтарамыз
    return res.status(201).json({ 
      success: true, 
      message: "Өтінім сәтті жіберілді!",
      password: generatedPassword // Міне, осы пароль экранға шығады
    });

  } catch (e) { 
    // Егер қате болса, жүктелген суреттерді өшіру
    for (const path of uploadedPaths) {
      await fetch(`${URL}/storage/v1/object/driver-cars/${path}`, { method: "DELETE", headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
    }
    return res.status(500).json({ success: false, error: e.message }); 
  }
}
