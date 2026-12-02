import crypto from "crypto";
import { promisify } from "util";

const scrypt = promisify(crypto.scrypt);
const COOKIE_NAME = "urzhar_driver_session";

// КҮТУ АҚЫСЫН ЕСЕПТЕУ ЕРЕЖЕЛЕРІ
const WAIT_FREE_MS = 5 * 60 * 1000;   // 5 минут тегін
const WAIT_RATE_PER_MIN = 10;         // ₸/минут

function calculateWaitingFee(driverArrivedAt) {
  if (!driverArrivedAt) return { minutes: 0, fee: 0, freeUntil: null };
  const arrivedMs = new Date(driverArrivedAt).getTime();
  if (isNaN(arrivedMs)) return { minutes: 0, fee: 0, freeUntil: null };
  
  const freeUntilMs = arrivedMs + WAIT_FREE_MS;
  const now = Date.now();
  
  if (now < freeUntilMs) {
    return { minutes: 0, fee: 0, freeUntil: new Date(freeUntilMs).toISOString() };
  }
  
  const paidMs = now - freeUntilMs;
  const paidMin = Math.floor(paidMs / 60000);
  return { 
    minutes: paidMin, 
    fee: paidMin * WAIT_RATE_PER_MIN, 
    freeUntil: new Date(freeUntilMs).toISOString() 
  };
}

function createSession(driverId, secret) {
  const expires = Date.now() + 7 * 86400000;
  const sig = crypto.createHmac("sha256", secret).update(`urzhar-driver:${driverId}:${expires}`).digest("hex");
  return `${driverId}.${expires}.${sig}`;
}

function getDriverId(req, secret) {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/(?:^|;\s*)urzhar_driver_session=([^;]+)/);
  if (!match) return null;
  let parts;
  try { parts = decodeURIComponent(match[1]).split("."); } catch { return null; }
  if (parts.length !== 3) return null;
  const [driverId, expiresText, sig] = parts;
  const expires = Number(expiresText);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(driverId) || !Number.isFinite(expires) || expires <= Date.now() || !/^[a-f0-9]{64}$/i.test(sig)) return null;
  const expected = crypto.createHmac("sha256", secret).update(`urzhar-driver:${driverId}:${expires}`).digest("hex");
  const a = Buffer.from(sig, "hex"), b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return driverId;
}

async function verifyPassword(password, storedHash) {
  if (typeof storedHash !== "string") return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hash] = parts;
  const storedKey = Buffer.from(hash, "hex");
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(derived, storedKey);
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

function getAlmatyWeek(date) {
  const shifted = new Date(date.getTime() + 5 * 60 * 60 * 1000);
  const day = shifted.getUTCDay();
  const offset = (day + 6) % 7;
  const monday = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - offset));
  const start = new Date(monday.getTime() - 5 * 60 * 60 * 1000);
  return { start, end: new Date(start.getTime() + 7 * 86400000) };
}

function normalizePhone(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.startsWith("8")) digits = "7" + digits.slice(1);
  if (digits.length === 10) digits = "7" + digits;
  return "+" + digits.slice(-11);
}

function getDistanceKm(lat1, lon1, lat2, lon2) {
  if (!lat1 || !lon1 || !lat2 || !lon2) return 999;
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon/2) * Math.sin(dLon/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const URL = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!URL || !KEY) return res.status(500).json({ success: false, message: "Сервер баптауы жоқ" });

  const action = req.query?.action || req.body?.action;
  const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

  // ==========================================
  // ★★★ 1-ҚАДАМ: SMS КОД ЖІБЕРУ (send-sms) ★★★
  // ==========================================
  if (action === "send_sms" && req.method === "POST") {
    const { phone } = req.body || {};
    if (!phone) return res.status(400).json({ success: false, message: "Телефон нөмірі қажет" });

    const cleanPhone = normalizePhone(phone);

    // Бұл нөмір тіркеліп қойған ба, тексереміз
    const checkRes = await fetch(`${URL}/rest/v1/drivers?phone=eq.${encodeURIComponent(cleanPhone)}&select=id,is_blocked`, { headers });
    const existing = await checkRes.json();
    
    if (existing.length > 0) {
      return res.status(409).json({ success: false, message: "Бұл нөмір бұрын тіркелген! Тікелей жүйеге кіріңіз." });
    }

    // 4 таңбалы код жасаймыз
    const code = Math.floor(1000 + Math.random() * 9000).toString();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString(); // 5 минут

    // Кодты sms_codes кестесіне сақтаймыз (бұл кесте Supabase-те болуы керек)
    // Кесте: id (uuid, default), phone (text, unique), code (text), expires_at (timestamp)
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
    // Қазір тестілеу режимінде консольге шығарамыз. Кейін осы жерге SMS провайдеріңнің API-ін қосасың.
    console.log(`[SMS ТЕСТ] ${cleanPhone} нөміріне код: ${code}`);

    return res.status(200).json({ success: true, message: "SMS код жіберілді" });
  }

  // ==========================================
  // ★★★ 2-ҚАДАМ: ТІРКЕЛУДІ АЯҚТАУ (register) ★★★
  // ==========================================
  if (action === "register" && req.method === "POST") {
    const { full_name, phone, code, password } = req.body || {};

    if (!full_name || !phone || !code || !password) {
      return res.status(400).json({ success: false, message: "Барлық өрістерді толтырыңыз!" });
    }
    if (password.length < 4) {
      return res.status(400).json({ success: false, message: "Құпиясөз кемінде 4 таңба болуы керек!" });
    }

    const cleanPhone = normalizePhone(phone);

    // 1. SMS кодты тексереміз
    const codeRes = await fetch(`${URL}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(cleanPhone)}&code=eq.${code}&select=*`, { headers });
    const codes = await codeRes.json();

    if (codes.length === 0) {
      return res.status(400).json({ success: false, message: "SMS код қате енгізілді!" });
    }
    if (new Date(codes[0].expires_at) < new Date()) {
      return res.status(400).json({ success: false, message: "Кодтың уақыты өтіп кетті. Қайта код алыңыз." });
    }

    // 2. Пайдаланушыны базаға сақтаймыз (құпиясөзді хэштеп)
    const passwordHash = await hashPassword(password);

    // Мұнда біз бұрынғыдай 'drivers' кестесін қолданамыз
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
      // Егер бірегейлік шектеуі бұзылса (нөмір бұрын тіркелген)
      if (errText.includes("duplicate key") || errText.includes("unique constraint")) {
         return res.status(409).json({ success: false, message: "Бұл нөмір бұрын тіркелген!" });
      }
      return res.status(500).json({ success: false, message: "Дерекқорға жазу кезінде қате кетті" });
    }

    // 3. Пайдаланылған кодты өшіреміз
    await fetch(`${URL}/rest/v1/sms_codes?phone=eq.${encodeURIComponent(cleanPhone)}`, {
      method: "DELETE", headers: headers
    });

    return res.status(201).json({ 
      success: true, 
      message: "Сәтті тіркелдіңіз! Енді жүйеге кіре аласыз." 
    });
  }

  // ==========================================
  // ★★★ 3-ҚАДАМ: ЖҮЙЕГЕ КІРУ (login) ★★★
  // ==========================================
  if (action === "login" && req.method === "POST") {
    const { phone, password } = req.body || {};
    const cleanPhone = normalizePhone(phone);
    
    const r = await fetch(`${URL}/rest/v1/drivers?phone=eq.${encodeURIComponent(cleanPhone)}&select=id,password_hash,is_blocked,block_reason&limit=1`, { headers });
    const drivers = await r.json();
    const driver = drivers[0];

    if (!driver || !(await verifyPassword(password, driver.password_hash))) {
      return res.status(401).json({ success: false, message: "Телефон немесе құпиясөз қате" });
    }
    
    if (driver.is_blocked) {
      return res.status(403).json({ success: false, blocked: true, reason: driver.block_reason });
    }
    
    // Сессия cookie орнатамыз
    res.setHeader("Set-Cookie", `${COOKIE_NAME}=${createSession(driver.id, KEY)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`);
    return res.status(200).json({ success: true });
  }

  if (action === "logout") {
    res.setHeader("Set-Cookie", `${COOKIE_NAME}=; Max-Age=0; Path=/`);
    return res.status(200).json({ success: true });
  }

  // ==========================================
  // ТӨМЕНДЕГІЛЕР - СЕССИЯНЫ ТАЛАП ЕТЕТІН ФУНКЦИЯЛАР
  // ==========================================
  const driverId = getDriverId(req, KEY);
  if (!driverId) return res.status(401).json({ success: false, message: "Сессия жоқ" });

  if (action === "toggle_online" && req.method === "POST") {
    const { is_online } = req.body;
    await fetch(`${URL}/rest/v1/drivers?id=eq.${driverId}`, {
      method: "PATCH", headers,
      body: JSON.stringify({ is_online: Boolean(is_online) })
    });
    return res.status(200).json({ success: true });
  }

  if (action === "update_location" && req.method === "POST") {
    const { latitude, longitude } = req.body;
    await fetch(`${URL}/rest/v1/drivers?id=eq.${driverId}`, {
      method: "PATCH", headers,
      body: JSON.stringify({ 
        current_latitude: Number(latitude), 
        current_longitude: Number(longitude),
        last_location_update: new Date().toISOString()
      })
    });
    return res.status(200).json({ success: true });
  }

  if (action === "stats" && req.method === "GET") {
    const [oRes, cRes, dRes] = await Promise.all([
      fetch(`${URL}/rest/v1/orders?driver_id=eq.${driverId}&status=eq.completed&select=price`, { headers }),
      fetch(`${URL}/rest/v1/driver_commissions?driver_id=eq.${driverId}&select=commission_amount,status,created_at`, { headers }),
      fetch(`${URL}/rest/v1/drivers?id=eq.${driverId}&select=average_rating,total_ratings`, { headers })
    ]);
    const orders = await oRes.json();
    const comms = await cRes.json();
    const driverInfo = (await dRes.json())[0] || {};

    const gross = orders.reduce((s, o) => s + Number(o.price || 0), 0);
    const commTotal = comms.reduce((s, c) => s + Number(c.commission_amount || 0), 0);
    const w = getAlmatyWeek(new Date());
    const wComms = comms.filter(c => new Date(c.created_at) >= w.start && new Date(c.created_at) < w.end);
    
    return res.status(200).json({
      success: true, 
      ridesCount: orders.length, 
      grossTotal: gross, 
      driverEarning: gross - commTotal, 
      commissionTotal: commTotal,
      average_rating: driverInfo.average_rating || 0,
      total_ratings: driverInfo.total_ratings || 0,
      weekly: { 
        start: w.start.toISOString(), end: w.end.toISOString(), 
        unpaid: wComms.filter(c=>c.status==="unpaid").reduce((s,c)=>s+Number(c.commission_amount),0), 
        paid: wComms.filter(c=>c.status==="paid").reduce((s,c)=>s+Number(c.commission_amount),0) 
      }
    });
  }

  if (action === "orders" && req.method === "GET") {
    const dRes = await fetch(`${URL}/rest/v1/drivers?id=eq.${driverId}&select=current_latitude,current_longitude`, { headers });
    const driverData = (await dRes.json())[0] || {};
    const dLat = driverData.current_latitude;
    const dLon = driverData.current_longitude;

    const nRes = await fetch(`${URL}/rest/v1/orders?status=eq.searching&select=*&order=created_at.asc`, { headers });
    const allNewOrders = await nRes.json();

    const filteredNewOrders = allNewOrders.filter(order => {
      if (!dLat || !dLon || !order.pickup_latitude) return true;
      const distance = getDistanceKm(dLat, dLon, order.pickup_latitude, order.pickup_longitude);
      return distance <= 30;
    });

    const mRes = await fetch(`${URL}/rest/v1/orders?driver_id=eq.${driverId}&status=in.(accepted,in_progress)&select=id,passenger_name,passenger_phone,pickup_address,destination_address,car_class,distance_km,price,status,created_at,pickup_latitude,pickup_longitude,destination_latitude,destination_longitude,driver_arrived_at,waiting_fee,waiting_minutes,free_wait_until&order=created_at.desc`, { headers });
    
    return res.status(200).json({ success: true, new_orders: filteredNewOrders, my_orders: await mRes.json() });
  }

  if (action === "accept" && req.method === "POST") {
    const { orderId } = req.body;
    const r = await fetch(`${URL}/rest/v1/orders?id=eq.${orderId}&status=eq.searching&driver_id=is.null`, {
      method: "PATCH", headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify({ driver_id: driverId, status: "accepted", accepted_at: new Date().toISOString() })
    });
    const updated = await r.json();
    if (!updated.length) return res.status(409).json({ success: false, message: "Басқа жүргізуші қабылдап қойды" });
    return res.status(200).json({ success: true });
  }

  if (action === "arrive" && req.method === "POST") {
    const { orderId } = req.body;
    const r = await fetch(`${URL}/rest/v1/orders?id=eq.${orderId}&driver_id=eq.${driverId}&status=eq.accepted`, {
      method: "PATCH", headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify({ driver_arrived_at: new Date().toISOString() })
    });
    const updated = await r.json();
    if (!updated.length) return res.status(409).json({ success: false, message: "Келгенін белгілеу мүмкін болмады" });
    return res.status(200).json({ success: true });
  }

  if (action === "start_ride" && req.method === "POST") {
    const { orderId } = req.body;
    
    const oRes = await fetch(`${URL}/rest/v1/orders?id=eq.${orderId}&driver_id=eq.${driverId}&status=eq.accepted&select=driver_arrived_at`, { headers });
    const orders = await oRes.json();
    if (!orders.length) return res.status(409).json({ success: false, message: "Сапарды бастау мүмкін емес" });

    const wait = calculateWaitingFee(orders[0].driver_arrived_at);

    const r = await fetch(`${URL}/rest/v1/orders?id=eq.${orderId}&driver_id=eq.${driverId}&status=eq.accepted`, {
      method: "PATCH", headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify({ 
        status: "in_progress", 
        in_progress_at: new Date().toISOString(),
        waiting_fee: wait.fee,
        waiting_minutes: wait.minutes,
        free_wait_until: wait.freeUntil
      })
    });
    const updated = await r.json();
    if (!updated.length) return res.status(409).json({ success: false, message: "Сапарды бастау мүмкін емес" });
    
    return res.status(200).json({ success: true, waiting_fee: wait.fee, waiting_minutes: wait.minutes });
  }

  if (action === "complete" && req.method === "POST") {
    const { orderId } = req.body;

    const oRes = await fetch(`${URL}/rest/v1/orders?id=eq.${orderId}&select=waiting_fee,waiting_minutes`, { headers });
    const oData = await oRes.json();
    const waitingFee = Number(oData[0]?.waiting_fee || 0);
    const waitingMinutes = Number(oData[0]?.waiting_minutes || 0);

    const r = await fetch(`${URL}/rest/v1/rpc/complete_taxi_order`, {
      method: "POST", headers, body: JSON.stringify({ p_order_id: orderId, p_driver_id: driverId })
    });
    const d = await r.json();
    if (!r.ok || !d.success) return res.status(409).json({ success: false, message: d.message || "Қате" });
    
    return res.status(200).json({ ...d, waiting_fee: waitingFee, waiting_minutes: waitingMinutes });
  }

  if (action === "cancel" && req.method === "POST") {
    await fetch(`${URL}/rest/v1/orders?id=eq.${req.body.orderId}&driver_id=eq.${driverId}&status=in.(accepted,in_progress)`, {
      method: "PATCH", headers, body: JSON.stringify({ driver_id: null, status: "searching", accepted_at: null, in_progress_at: null, driver_arrived_at: null, waiting_fee: 0, waiting_minutes: 0 })
    });
    return res.status(200).json({ success: true });
  }

  if (action === "share_location" && req.method === "POST") {
    const { latitude, longitude } = req.body;
    await fetch(`${URL}/rest/v1/orders?driver_id=eq.${driverId}&status=in.(accepted,in_progress)`, {
      method: "PATCH", headers,
      body: JSON.stringify({ driver_current_latitude: Number(latitude), driver_current_longitude: Number(longitude), driver_location_updated_at: new Date().toISOString() })
    });
    return res.status(200).json({ success: true });
  }

  if (action === "messages" && req.method === "GET") {
    const r = await fetch(`${URL}/rest/v1/driver_messages?driver_id=eq.${driverId}&order=created_at.asc&limit=200`, { headers });
    const msgs = await r.json();
    await fetch(`${URL}/rest/v1/driver_messages?driver_id=eq.${driverId}&sender_role=eq.admin&read_at=is.null`, {
      method: "PATCH", headers, body: JSON.stringify({ read_at: new Date().toISOString() })
    });
    return res.status(200).json({ success: true, messages: msgs });
  }

  if (action === "send_message" && req.method === "POST") {
    await fetch(`${URL}/rest/v1/driver_messages`, {
      method: "POST", headers, body: JSON.stringify({ driver_id: driverId, sender_role: "driver", message: req.body.message })
    });
    return res.status(201).json({ success: true });
  }

  return res.status(400).json({ success: false, message: "Белгісіз әрекет" });
}
