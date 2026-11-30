import crypto from "crypto";
import { promisify } from "util";
const scrypt = promisify(crypto.scrypt);

function verifyAdmin(req, password) {
  const match = (req.headers.cookie || "").match(/(?:^|;\s*)urzhar_admin_session=([^;]+)/);
  if (!match) return false;
  const [expires, sig] = match[1].split(".");
  if (Number(expires) <= Date.now()) return false;
  const expected = crypto.createHmac("sha256", password).update("urzhar-admin:" + expires).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
}

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const password = process.env.ADMIN_PASSWORD;
  const URL = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const action = req.query?.action || req.body?.action;
  const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

  if (action === "login" && req.method === "POST") {
    if (req.body.password !== password) return res.status(401).json({ success: false, message: "Қате" });
    const expires = Date.now() + 8 * 3600000;
    const sig = crypto.createHmac("sha256", password).update("urzhar-admin:" + expires).digest("hex");
    res.setHeader("Set-Cookie", `urzhar_admin_session=${expires}.${sig}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800`);
    return res.status(200).json({ success: true });
  }

  if (!verifyAdmin(req, password)) return res.status(401).json({ success: false, message: "Рұқсат жоқ" });

  if (action === "applications" && req.method === "GET") {
    const r = await fetch(`${URL}/rest/v1/driver_applications?status=eq.pending&select=*`, { headers });
    const apps = await r.json();
    
    const withPhotos = await Promise.all(apps.map(async a => {
      const urls = {};
      const photoKeys = ['car_photo_path', 'id_card_front_path', 'id_card_back_path', 'driver_license_path', 'selfie_path'];
      
      await Promise.all(photoKeys.map(async key => {
        if (a[key]) {
          const pr = await fetch(`${URL}/storage/v1/object/sign/driver-cars/${a[key]}`, { method: "POST", headers, body: JSON.stringify({ expiresIn: 3600 }) });
          const pd = await pr.json();
          if (pd.signedURL) urls[key.replace('_path', '_url')] = pd.signedURL.startsWith("http") ? pd.signedURL : `${URL}${pd.signedURL}`;
        }
      }));
      return { ...a, ...urls };
    }));
    return res.status(200).json({ success: true, applications: withPhotos });
  }

  if (action === "approve" && req.method === "POST") {
    const tempPass = crypto.randomBytes(4).toString("hex");
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = `scrypt$${salt}$${(await scrypt(tempPass, salt, 64)).toString("hex")}`;
    const r = await fetch(`${URL}/rest/v1/rpc/approve_driver_application`, { method: "POST", headers, body: JSON.stringify({ p_application_id: req.body.id, p_password_hash: hash }) });
    const d = await r.json();
    return res.status(200).json({ success: true, temporary_password: tempPass, driver_id: d.driver_id });
  }

  if (action === "reject" && req.method === "POST") {
    await fetch(`${URL}/rest/v1/driver_applications?id=eq.${req.body.id}`, { method: "PATCH", headers, body: JSON.stringify({ status: "rejected" }) });
    return res.status(200).json({ success: true });
  }

  // ★★★ ЖҮРГІЗУШІЛЕР ТІЗІМІН КОМИССИЯМЕН ҚАЙТАРУ (ҚАТЕСІЗ НҰСҚА) ★★★
  if (action === "drivers" && req.method === "GET") {
    try {
      // 1. Жүргізушілерді аламыз
      const r = await fetch(`${URL}/rest/v1/drivers?select=id,full_name,phone,is_blocked,deleted_at`, { headers });
      if (!r.ok) throw new Error("Драйверлерді алу мүмкін болмады");
      const drivers = await r.json();

      // 2. Әр жүргізушінің комиссиясын есептейміз
      const driversWithCommission = await Promise.all(drivers.map(async (dr) => {
        let unpaid = 0;
        let paid = 0;

        try {
          // Төленбеген комиссиялар (қате шықса да тоқтамайды)
          const unpaidRes = await fetch(`${URL}/rest/v1/driver_commissions?driver_id=eq.${dr.id}&status=eq.unpaid&select=amount`, { headers });
          if (unpaidRes.ok) {
            const unpaidData = await unpaidRes.json();
            if (Array.isArray(unpaidData)) {
              unpaid = unpaidData.reduce((sum, item) => sum + Number(item.amount || 0), 0);
            }
          }
        } catch (e) { console.warn("Unpaid commission error:", e); }

        try {
          // Төленген комиссиялар
          const paidRes = await fetch(`${URL}/rest/v1/driver_commissions?driver_id=eq.${dr.id}&status=eq.paid&select=amount`, { headers });
          if (paidRes.ok) {
            const paidData = await paidRes.json();
            if (Array.isArray(paidData)) {
              paid = paidData.reduce((sum, item) => sum + Number(item.amount || 0), 0);
            }
          }
        } catch (e) { console.warn("Paid commission error:", e); }

        return { ...dr, unpaid_commission: unpaid, paid_commission: paid };
      }));

      return res.status(200).json({ success: true, drivers: driversWithCommission });
    } catch (error) {
      console.error("Drivers fetch error:", error);
      return res.status(500).json({ success: false, message: "Серверде қате шықты" });
    }
  }
  // ★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★

  if (["block_driver", "unblock_driver", "delete_driver"].includes(action)) {
    const data = action === "block_driver" ? { is_blocked: true } : action === "unblock_driver" ? { is_blocked: false } : { is_blocked: true, deleted_at: new Date().toISOString() };
    await fetch(`${URL}/rest/v1/drivers?id=eq.${req.body.driver_id}`, { method: "PATCH", headers, body: JSON.stringify(data) });
    return res.status(200).json({ success: true });
  }

  if (action === "commissions" && req.method === "GET") {
    const [cRes, dRes] = await Promise.all([
      fetch(`${URL}/rest/v1/driver_commissions?select=*,drivers(full_name,phone)`, { headers }),
      fetch(`${URL}/rest/v1/drivers?select=id,full_name,phone`, { headers })
    ]);
    return res.status(200).json({ success: true, commissions: await cRes.json(), drivers: await dRes.json() });
  }

  if (action === "mark_paid" && req.method === "POST") {
    const driverId = req.body.driver_id;
    if (!driverId) return res.status(400).json({ success: false, message: "Жүргізуші ID қажет" });

    const q = `driver_id=eq.${driverId}&status=eq.unpaid`;
    const r = await fetch(`${URL}/rest/v1/driver_commissions?${q}`, { 
      method: "PATCH", 
      headers: { ...headers, Prefer: "return=representation" }, 
      body: JSON.stringify({ status: "paid", paid_at: new Date().toISOString() }) 
    });
    const updated = await r.json();
    return res.status(200).json({ success: true, count: updated.length });
  }

  if (action === "messages" && req.method === "GET") {
    const r = await fetch(`${URL}/rest/v1/driver_messages?driver_id=eq.${req.query.driver_id}&order=created_at.asc&limit=200`, { headers });
    return res.status(200).json({ success: true, messages: await r.json() });
  }

  if (action === "send_message" && req.method === "POST") {
    await fetch(`${URL}/rest/v1/driver_messages`, { method: "POST", headers, body: JSON.stringify({ driver_id: req.body.driver_id, sender_role: "admin", message: req.body.message }) });
    return res.status(200).json({ success: true });
  }

  return res.status(400).json({ success: false });
}
