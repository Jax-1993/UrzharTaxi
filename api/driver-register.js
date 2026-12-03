import { randomUUID } from "crypto";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ success: false, error: "Тек POST" });
  
  const { 
    full_name, phone, car_brand, car_model, car_year, car_number, car_class, 
    car_photo_base64, id_front_base64, id_back_base64, license_base64, selfie_base64 
  } = req.body || {};
  
  // Енді тек аты, телефон, көлік маркасы, моделі және нөмірі міндетті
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

  // Суреттерді дайындау (тек бар болса)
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

    // Дерекқорға сақтау
    const dbRes = await fetch(`${URL}/rest/v1/driver_applications`, {
      method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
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
        status: "pending" 
      })
    });
    
    if (!dbRes.ok) {
      throw new Error("Өтінім сақталмады (телефон бұрын тіркелген болуы мүмкін)");
    }

    return res.status(201).json({ success: true, message: "Өтінім сәтті жіберілді!" });

  } catch (e) { 
    // Егер қате болса, жүктелген суреттерді өшіру
    for (const path of uploadedPaths) {
      await fetch(`${URL}/storage/v1/object/driver-cars/${path}`, { method: "DELETE", headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
    }
    return res.status(500).json({ success: false, error: e.message }); 
  }
}
