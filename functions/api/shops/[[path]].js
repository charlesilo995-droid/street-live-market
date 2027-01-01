const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json; charset=utf-8",
};

function reply(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, ...extraHeaders } });
}

async function sendVendorOrderWhatsApp(env, shop, order) {
  const token = String(env.WHATSAPP_ACCESS_TOKEN || "");
  const phoneNumberId = String(env.WHATSAPP_PHONE_NUMBER_ID || "");
  const templateName = String(env.WHATSAPP_TEMPLATE_NAME || "new_order_alert");
  const language = String(env.WHATSAPP_TEMPLATE_LANGUAGE || "en");
  const recipient = String(shop.whatsapp || "").replace(/[^0-9]/g, "");
  if (!token || !phoneNumberId || !recipient || !/^\\d{8,15}$/.test(recipient)) return false;
  try {
    const response = await fetch("https://graph.facebook.com/v27.0/" + encodeURIComponent(phoneNumberId) + "/messages", {
      method: "POST",
      headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: recipient,
        type: "template",
        template: {
          name: templateName,
          language: { code: language },
          components: [{
            type: "body",
            parameters: [
              { type: "text", text: String(order.orderNumber) },
              { type: "text", text: String(order.customerName).slice(0, 100) },
              { type: "text", text: "NGN " + Number(order.total).toLocaleString("en-NG") }
            ]
          }]
        }
      })
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("WhatsApp order alert failed:", response.status, detail.slice(0, 500));
      return false;
    }
    return true;
  } catch (error) {
    console.error("WhatsApp order alert error:", error?.message || error);
    return false;
  }
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
async function passwordHash(password, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/.{2}/g).map(x => parseInt(x, 16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, "0")).join("");
}
function randomHex(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, "0")).join("");
}
function sessionCookie(token, maxAge = 2592000) {
  return "oda_session=" + token + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
}
function readCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  const item = raw.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : "";
}
async function sessionShop(request, env) {
  const token = readCookie(request, "oda_session");
  if (!token) return "";
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT shop_slug FROM vendor_sessions WHERE token_hash = ? AND expires_at > ?").bind(hash, Date.now()).first();
  return row?.shop_slug || "";
}
async function createVendorSession(env, slug, headers = {}) {
  const token = randomHex(32);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO vendor_sessions (token_hash,shop_slug,expires_at,created_at) VALUES (?,?,?,?)")
    .bind(await sha256Hex(token), slug, now + 30 * 24 * 60 * 60 * 1000, now).run();
  return reply({ ok: true, shopSlug: slug }, 200, { "Set-Cookie": sessionCookie(token) });
}

function cleanSlug(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 80);
}

function safeShop(row) {
  if (!row) return null;
  const { pin_salt, pin_hash, ...shop } = row;
  return {
    slug: shop.slug, name: shop.name, bio: shop.bio || "", location: shop.location || "",
    hours: shop.hours || "", whatsapp: shop.whatsapp || "", deliveryFee: Number(shop.delivery_fee || 0),
    bankDetails: shop.bank_details || "", verified: Number(shop.is_verified || 0) === 1
  };
}

function safeProduct(row) {
  return {
    id: row.id, name: row.name, category: row.category || "Other", price: Number(row.price || 0),
    note: row.note || "", image: row.image_url, mediaType: row.media_type || "image", available: Number(row.is_available ?? 1) === 1, stockQuantity: row.stock_quantity == null ? null : Number(row.stock_quantity)
  };
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (!env.DB) return reply({ error: "Database binding DB is not configured." }, 503);

  const segments = Array.isArray(params.path) ? params.path : String(params.path || "").split("/").filter(Boolean);
  const slug = cleanSlug(segments[0]);
  const action = segments[1] || "";
  const productId = segments[2] || "";
  if (slug === "admin") {
    try {
      const configured = String(env.ODA_ADMIN_TOKEN || "");
      const supplied = String(request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (!configured || !supplied || await sha256Hex(supplied) !== await sha256Hex(configured)) {
        return reply({ error: "Admin access denied." }, 401);
      }
      if (action === "verifications" && request.method === "GET") {
        const { results } = await env.DB.prepare("SELECT v.shop_slug,v.business_type,v.website,v.social_profile,v.notes,v.status,v.submitted_at,v.reviewed_at,v.admin_note,s.name AS shop_name,s.location,s.whatsapp FROM oda_vendor_verifications v LEFT JOIN oda_shops s ON s.slug=v.shop_slug ORDER BY CASE v.status WHEN 'pending' THEN 0 WHEN 'verified' THEN 1 ELSE 2 END,v.submitted_at DESC LIMIT 200").all();
        return reply({ verifications: results || [] });
      }
      if (action === "verifications" && request.method === "PATCH" && productId) {
        const body = await request.json().catch(() => ({}));
        const status = String(body.status || "");
        if (!["verified","rejected","pending"].includes(status)) return reply({ error: "Choose a valid verification status." }, 400);
        const result = await env.DB.prepare("UPDATE oda_vendor_verifications SET status=?,reviewed_at=?,admin_note=? WHERE shop_slug=?").bind(status,status === "pending" ? null : Date.now(),String(body.adminNote || "").slice(0,500),productId).run();
        if (!result.meta?.changes) return reply({ error: "Verification request not found." }, 404);
        return reply({ ok: true, status });
      }
      if (action === "reports" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT r.id,r.shop_slug,r.reason,r.details,r.status,r.created_at,s.name AS shop_name FROM oda_shop_reports r LEFT JOIN oda_shops s ON s.slug=r.shop_slug ORDER BY CASE r.status WHEN 'new' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END, r.created_at DESC LIMIT 200"
        ).all();
        return reply({ reports: results || [] });
      }
      if (action === "reports" && request.method === "PATCH" && productId) {
        const body = await request.json().catch(() => ({}));
        const status = String(body.status || "");
        if (!["new","reviewing","resolved","dismissed"].includes(status)) return reply({ error: "Choose a valid report status." }, 400);
        const result = await env.DB.prepare("UPDATE oda_shop_reports SET status = ? WHERE id = ?").bind(status, productId).run();
        if (!result.meta?.changes) return reply({ error: "Report not found." }, 404);
        return reply({ ok: true, status });
      }
      if (action === "feedback" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT id,rating,topic,message,status,created_at FROM oda_customer_feedback ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END, created_at DESC LIMIT 200"
        ).all();
        return reply({ feedback: results || [] });
      }
      if (action === "feedback" && request.method === "PATCH" && productId) {
        const body = await request.json().catch(() => ({}));
        const status = String(body.status || "");
        if (!["new","reviewing","resolved","dismissed"].includes(status)) return reply({ error: "Choose a valid feedback status." }, 400);
        const result = await env.DB.prepare("UPDATE oda_customer_feedback SET status = ? WHERE id = ?").bind(status, productId).run();
        if (!result.meta?.changes) return reply({ error: "Feedback item not found." }, 404);
        return reply({ ok: true, status });
      }
      return reply({ error: "Admin route not found." }, 404);
    } catch (error) {
      console.error("Admin report service error:", error?.message || error);
      return reply({ error: "Could not load the report service. Please try again." }, 500);
    }
  }

  if (slug === "auth") {
    try {
      if (action === "referrals" && request.method === "GET") {
        const sessionSlug = await sessionShop(request, env);
        if (!sessionSlug) return reply({ error: "Please log in to view vendor referrals." }, 401);
        const countRow = await env.DB.prepare("SELECT COUNT(*) AS total FROM vendor_accounts WHERE referred_by_shop_slug = ?").bind(sessionSlug).first();
        const leaderboardRows = await env.DB.prepare("SELECT va.referred_by_shop_slug AS shop_slug, COALESCE(s.name, va.referred_by_shop_slug) AS shop_name, COUNT(*) AS referrals FROM vendor_accounts va LEFT JOIN oda_shops s ON s.slug = va.referred_by_shop_slug WHERE va.referred_by_shop_slug IS NOT NULL AND va.referred_by_shop_slug != '' GROUP BY va.referred_by_shop_slug ORDER BY referrals DESC, shop_name COLLATE NOCASE ASC LIMIT 10").all();
        const leaderboard = (leaderboardRows.results || []).map((row,index)=>({rank:index+1,shopName:row.shop_name,referrals:Number(row.referrals||0),isYou:row.shop_slug===sessionSlug}));
        const myRankRow = await env.DB.prepare("SELECT COUNT(*) + 1 AS rank FROM (SELECT referred_by_shop_slug, COUNT(*) AS total FROM vendor_accounts WHERE referred_by_shop_slug IS NOT NULL AND referred_by_shop_slug != '' GROUP BY referred_by_shop_slug HAVING COUNT(*) > (SELECT COUNT(*) FROM vendor_accounts WHERE referred_by_shop_slug = ?))").bind(sessionSlug).first();
        return reply({ shopSlug: sessionSlug, count: Number(countRow?.total || 0), leaderboard, rank: Number(myRankRow?.rank || 1) });
      }
      if (action === "verification" && request.method === "GET") {
        const sessionSlug = await sessionShop(request, env);
        if (!sessionSlug) return reply({ error: "Please log in to manage verification." }, 401);
        const row = await env.DB.prepare("SELECT shop_slug,business_type,website,social_profile,notes,status,submitted_at,reviewed_at,admin_note FROM oda_vendor_verifications WHERE shop_slug=?").bind(sessionSlug).first();
        return reply({ verification: row || null });
      }
      if (action === "verification" && request.method === "POST") {
        const sessionSlug = await sessionShop(request, env);
        if (!sessionSlug) return reply({ error: "Please log in to submit verification." }, 401);
        const body = await request.json().catch(() => ({}));
        const businessType = String(body.businessType || "").trim().slice(0,80);
        const website = String(body.website || "").trim().slice(0,240);
        const socialProfile = String(body.socialProfile || "").trim().slice(0,240);
        const notes = String(body.notes || "").trim().slice(0,600);
        if (!businessType) return reply({ error: "Tell us what kind of business this shop operates." }, 400);
        for (const value of [website,socialProfile]) { if (value && !value.toLowerCase().startsWith("https://")) return reply({ error: "Website and social profile links must start with https://." }, 400); }
        const existing = await env.DB.prepare("SELECT status FROM oda_vendor_verifications WHERE shop_slug=?").bind(sessionSlug).first();
        if (existing?.status === "verified") return reply({ error: "This shop is already verified." }, 409);
        await env.DB.prepare("INSERT INTO oda_vendor_verifications (shop_slug,business_type,website,social_profile,notes,status,submitted_at,reviewed_at,admin_note) VALUES (?,?,?,?,?,'pending',?,NULL,'') ON CONFLICT(shop_slug) DO UPDATE SET business_type=excluded.business_type,website=excluded.website,social_profile=excluded.social_profile,notes=excluded.notes,status='pending',submitted_at=excluded.submitted_at,reviewed_at=NULL,admin_note=''").bind(sessionSlug,businessType,website,socialProfile,notes,Date.now()).run();
        return reply({ ok: true, status: "pending", message: "Your request has been submitted for review." }, 201);
      }
      if (action === "me" && request.method === "GET") {
        const sessionSlug = await sessionShop(request, env);
        if (!sessionSlug) return reply({ authenticated: false }, 401);
        const account = await env.DB.prepare("SELECT display_name,email,shop_slug FROM vendor_accounts WHERE shop_slug = ?").bind(sessionSlug).first();
        return reply({ authenticated: !!account, account: account ? { name: account.display_name, email: account.email, shopSlug: account.shop_slug } : null });
      }
      if (action === "forgot-password" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const email = String(body.email || "").trim().toLowerCase().slice(0,180);
        if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) return reply({ error: "Enter a valid email address." }, 400);
        const account = await env.DB.prepare("SELECT email FROM vendor_accounts WHERE email = ?").bind(email).first();
        if (!account) return reply({ message: "If this email belongs to a vendor account, a password reset link has been sent." });
        if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return reply({ error: "Password reset email is not configured yet. Please contact the site administrator." }, 503);
        const token = randomHex(32);
        const tokenHash = await sha256Hex(token);
        const now = Date.now();
        await env.DB.prepare("DELETE FROM vendor_password_resets WHERE email = ? OR expires_at < ?").bind(email, now).run();
        await env.DB.prepare("INSERT INTO vendor_password_resets (token_hash,email,expires_at,created_at) VALUES (?,?,?,?)").bind(tokenHash, email, now + 30 * 60 * 1000, now).run();
        const resetUrl = new URL("/", request.url);
        resetUrl.searchParams.set("reset", token);
        const emailResponse = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: env.EMAIL_FROM,
            to: [email],
            subject: "Reset your WHATSAPP ODA password",
            html: '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;background:#08080a;color:#f7f5f0;padding:28px;border-radius:16px"><h2 style="color:#d6b36a">WHATSAPP ODA</h2><p>We received a request to reset your vendor account password.</p><p><a href="' + resetUrl.toString() + '" style="display:inline-block;background:#d6b36a;color:#08080a;padding:13px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Reset my password</a></p><p>This link expires in 30 minutes and can only be used once. If you did not request this, you can ignore this email.</p></div>',
            text: "Reset your WHATSAPP ODA password using this link (expires in 30 minutes): " + resetUrl.toString()
          })
        });
        if (!emailResponse.ok) {
          await env.DB.prepare("DELETE FROM vendor_password_resets WHERE token_hash = ?").bind(tokenHash).run();
          console.error("Password reset email delivery failed:", await emailResponse.text());
          return reply({ error: "We could not send the reset email right now. Please try again later." }, 502);
        }
        return reply({ message: "If this email belongs to a vendor account, a password reset link has been sent." });
      }
      if (action === "reset-password" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const token = String(body.token || "");
        const password = String(body.password || "");
        if (!token || password.length < 8) return reply({ error: "Use the reset link and enter a password of at least 8 characters." }, 400);
        const tokenHash = await sha256Hex(token);
        const reset = await env.DB.prepare("SELECT email FROM vendor_password_resets WHERE token_hash = ? AND expires_at > ?").bind(tokenHash, Date.now()).first();
        if (!reset) return reply({ error: "This reset link is invalid or has expired. Request a new one." }, 400);
        const account = await env.DB.prepare("SELECT shop_slug FROM vendor_accounts WHERE email = ?").bind(reset.email).first();
        if (!account) return reply({ error: "This vendor account could not be found." }, 404);
        const salt = randomHex(16);
        const hash = await passwordHash(password, salt);
        await env.DB.prepare("UPDATE vendor_accounts SET password_salt = ?, password_hash = ? WHERE email = ?").bind(salt, hash, reset.email).run();
        await env.DB.prepare("DELETE FROM vendor_password_resets WHERE email = ?").bind(reset.email).run();
        await env.DB.prepare("DELETE FROM vendor_sessions WHERE shop_slug = ?").bind(account.shop_slug).run();
        return reply({ ok: true, email: reset.email });
      }
      if (action === "logout" && request.method === "POST") {
        const token = readCookie(request, "oda_session");
        if (token) await env.DB.prepare("DELETE FROM vendor_sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
        return reply({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
      }
      if (action === "register" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const name = String(body.name || "").trim().slice(0,100);
        const email = String(body.email || "").trim().toLowerCase().slice(0,180);
        const password = String(body.password || "");
        const shopName = String(body.shopName || "").trim().slice(0,120);
        const whatsapp = String(body.whatsapp || "").replace(/[^0-9+]/g,"").slice(0,24);
        if (!name || !shopName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
          return reply({ error: "Enter your name, shop name, a valid email and a password of at least 8 characters." }, 400);
        }
        const referralCode = cleanSlug(body.referralCode || "");
        const referrer = referralCode ? await env.DB.prepare("SELECT shop_slug FROM vendor_accounts WHERE shop_slug = ?").bind(referralCode).first() : null;
        const referredBy = referrer && referralCode !== "" ? referrer.shop_slug : null;
        const duplicate = await env.DB.prepare("SELECT id FROM vendor_accounts WHERE email = ?").bind(email).first();
        if (duplicate) return reply({ error: "This email already has a vendor account. Please log in." }, 409);
        const base = cleanSlug(shopName).slice(0,48) || "my-shop";
        const slug = base + "-" + randomHex(3);
        const salt = randomHex(16);
        const hash = await passwordHash(password, salt);
        const now = Date.now();
        await env.DB.prepare("INSERT INTO oda_shops (slug,name,bio,location,hours,whatsapp,delivery_fee,bank_details,pin_salt,pin_hash,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(slug, shopName, "Welcome to my shop.", "", "", whatsapp, 0, "", "", "", now, now).run();
        await env.DB.prepare("INSERT INTO vendor_accounts (id,email,display_name,password_salt,password_hash,shop_slug,created_at,referred_by_shop_slug) VALUES (?,?,?,?,?,?,?,?)")
          .bind(crypto.randomUUID(), email, name, salt, hash, slug, now, referredBy).run();
        return await createVendorSession(env, slug);
      }
      if (action === "login" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        const account = await env.DB.prepare("SELECT password_salt,password_hash,shop_slug FROM vendor_accounts WHERE email = ?").bind(email).first();
        if (!account || await passwordHash(password, account.password_salt) !== account.password_hash) {
          return reply({ error: "Email or password is incorrect." }, 401);
        }
        return await createVendorSession(env, account.shop_slug);
      }
      return reply({ error: "Authentication route not found." }, 404);
    } catch (error) {
      return reply({ error: "Account service error. Please try again." }, 500);
    }
  }

  if (!slug) return reply({ error: "A valid shop slug is required." }, 400);

  try {
    if (request.method === "GET" && !action) {
      const shop = await env.DB.prepare("SELECT s.*,CASE WHEN v.status = 'verified' THEN 1 ELSE 0 END AS is_verified FROM oda_shops s LEFT JOIN oda_vendor_verifications v ON v.shop_slug=s.slug WHERE s.slug = ?").bind(slug).first();
      if (!shop) return reply({ shop: null, products: [] });
      const { results } = await env.DB.prepare("SELECT * FROM oda_products WHERE shop_slug = ? ORDER BY created_at DESC").bind(slug).all();
      return reply({ shop: safeShop(shop), products: results.map(safeProduct) });
    }

    if (request.method === "POST" && action === "reports") {
      const body = await request.json().catch(() => ({}));
      // Honeypot field catches basic automated submissions without collecting customer identity.
      if (String(body.website || "").trim()) return reply({ ok: true, message: "Thank you. Your report has been received." }, 201);
      const reason = String(body.reason || "").trim().slice(0,60);
      const details = String(body.details || "").trim().slice(0,800);
      const allowedReasons = ["Fake or misleading shop information","Suspicious product or listing","Impersonation or stolen images","Scam or payment concern","Harassment or unsafe content","Other"];
      if (!allowedReasons.includes(reason)) return reply({ error: "Please choose a report reason." }, 400);
      if (details.length < 10) return reply({ error: "Please add a little more detail (at least 10 characters)." }, 400);
      const shop = await env.DB.prepare("SELECT slug FROM oda_shops WHERE slug = ?").bind(slug).first();
      if (!shop) return reply({ error: "This shop could not be found." }, 404);
      const id = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO oda_shop_reports (id,shop_slug,reason,details,status,created_at) VALUES (?,?,?,?,'new',?)")
        .bind(id, slug, reason, details, Date.now()).run();
      return reply({ ok: true, message: "Thank you. Your report has been received." }, 201);
    }

    if (request.method === "GET" && action === "orders" && productId) {
      const suppliedPhone = String(url.searchParams.get("phone") || "").replace(/[^0-9]/g, "");
      if (suppliedPhone.length < 7 || suppliedPhone.length > 15) return reply({ error: "Enter the phone number used at checkout." }, 400);
      const order = await env.DB.prepare("SELECT id,shop_slug,customer_phone,delivery_method,items_json,subtotal,delivery_fee,total,status,created_at,updated_at FROM oda_orders WHERE shop_slug=? AND (id=? OR upper(substr(id,1,8))=upper(?))").bind(slug, productId, productId).first();
      if (!order) return reply({ error: "We couldn't find that order. Check the order reference and try again." }, 404);
      const storedPhone = String(order.customer_phone || "").replace(/[^0-9]/g, "");
      const normalizePhone = value => value.startsWith("0") ? "234" + value.slice(1) : value;
      if (!storedPhone || normalizePhone(storedPhone) !== normalizePhone(suppliedPhone)) return reply({ error: "The order reference and phone number do not match." }, 403);
      let items = [];
      try { items = JSON.parse(order.items_json || "[]").map(item => ({ name: String(item.name || "Product"), quantity: Number(item.quantity || 0), lineTotal: Number(item.lineTotal || 0) })); } catch {}
      return reply({ order: { orderNumber: String(order.id).slice(0,8).toUpperCase(), status: order.status, deliveryMethod: order.delivery_method, items, subtotal: Number(order.subtotal || 0), deliveryFee: Number(order.delivery_fee || 0), total: Number(order.total || 0), createdAt: Number(order.created_at || 0), updatedAt: Number(order.updated_at || 0) } });
    }

    if (request.method === "GET" && action === "orders") {
      const sessionSlug = await sessionShop(request, env);
      const suppliedKey = String(url.searchParams.get("vendorKey") || "");
      const shopAuth = await env.DB.prepare("SELECT pin_hash FROM oda_shops WHERE slug = ?").bind(slug).first();
      const suppliedHash = suppliedKey ? await sha256Hex(suppliedKey) : "";
      const legacyAuthorized = !!(shopAuth && shopAuth.pin_hash && suppliedHash === shopAuth.pin_hash);
      if (sessionSlug !== slug && !legacyAuthorized) return reply({ error: "Please log in to view this shop's orders." }, 403);
      const { results } = await env.DB.prepare("SELECT * FROM oda_orders WHERE shop_slug = ? ORDER BY created_at DESC LIMIT 100").bind(slug).all();
      return reply({ orders: results.map(row => ({...row, items: JSON.parse(row.items_json || "[]")})) });
    }

    if (request.method === "POST" && action === "orders") {
      const body = await request.json().catch(() => ({}));
      const customerName = String(body.customerName || "").trim().slice(0,100);
      const customerPhone = String(body.customerPhone || "").trim().slice(0,32);
      const deliveryMethod = body.deliveryMethod === "Pickup" ? "Pickup" : "Delivery";
      const deliveryAddress = String(body.deliveryAddress || "").trim().slice(0,300);
      const note = String(body.note || "").trim().slice(0,500);
      const requestedItems = Array.isArray(body.items) ? body.items.slice(0,30) : [];
      if (!customerName || !requestedItems.length) return reply({ error: "Customer name and at least one product are required." }, 400);
      const customerPhoneDigits = customerPhone.replace(/[^0-9]/g, "");
      if (customerPhoneDigits.length < 7 || customerPhoneDigits.length > 15) return reply({ error: "Enter a valid phone number so you can track your order." }, 400);
      if (deliveryMethod === "Delivery" && !deliveryAddress) return reply({ error: "A delivery address is required." }, 400);
      const shop = await env.DB.prepare("SELECT delivery_fee,whatsapp,name FROM oda_shops WHERE slug = ?").bind(slug).first();
      if (!shop) return reply({ error: "This shop could not be found." }, 404);
      const items = [];
      let subtotal = 0;
      for (const requested of requestedItems) {
        const productId = String(requested?.productId || "").slice(0,80);
        const quantity = Math.max(0, Math.min(99, Math.floor(Number(requested?.quantity || 0))));
        if (!productId || quantity < 1) return reply({ error: "One of the order items is invalid." }, 400);
        const product = await env.DB.prepare("SELECT id,name,price,is_available,stock_quantity FROM oda_products WHERE id = ? AND shop_slug = ?").bind(productId, slug).first();
        if (!product || Number(product.is_available ?? 1) !== 1) return reply({ error: "A selected product is currently unavailable. Please refresh the shop and choose another item." }, 409);
        if (product.stock_quantity != null && quantity > Number(product.stock_quantity)) return reply({ error: product.name + " has only " + Number(product.stock_quantity) + " left in stock. Please update the quantity in your bag." }, 409);
        const unitPrice = Math.max(0, Number(product.price || 0));
        const lineTotal = unitPrice * quantity;
        subtotal += lineTotal;
        items.push({ productId, name: product.name, quantity, unitPrice, lineTotal });
      }
      if (!Number.isSafeInteger(subtotal)) return reply({ error: "The order total is too large." }, 400);
      const deliveryFee = deliveryMethod === "Delivery" ? Math.max(0, Number(shop.delivery_fee || 0)) : 0;
      const total = subtotal + deliveryFee;
      const id = crypto.randomUUID();
      const now = Date.now();
      await env.DB.prepare("INSERT INTO oda_orders (id,shop_slug,customer_name,customer_phone,delivery_method,delivery_address,note,items_json,subtotal,delivery_fee,total,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'new',?,?)")
        .bind(id, slug, customerName, customerPhone, deliveryMethod, deliveryAddress, note, JSON.stringify(items), subtotal, deliveryFee, total, now, now).run();
      const order = { id, orderNumber: id.slice(0,8).toUpperCase(), customerName, items, subtotal, deliveryFee, total, status: "new", createdAt: now };
      // Notifications are best-effort: a WhatsApp API issue must never undo a saved order.
      await sendVendorOrderWhatsApp(env, shop, order);
      return reply({ ok: true, order: { ...order, customerName: undefined } }, 201);
    }

    const body = await request.json().catch(() => ({}));
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
      const authorizedSlug = await sessionShop(request, env);
      const shopAuth = await env.DB.prepare("SELECT pin_hash FROM oda_shops WHERE slug = ?").bind(slug).first();
      const suppliedKey = String(body.vendorKey || "");
      const suppliedHash = suppliedKey ? await sha256Hex(suppliedKey) : "";
      const legacyAuthorized = !!(shopAuth && shopAuth.pin_hash && suppliedHash === shopAuth.pin_hash);
      if (authorizedSlug !== slug && !legacyAuthorized) {
        return reply({ error: "Please log in with the vendor account that owns this shop." }, 403);
      }
    }
    const now = Date.now();

    if (request.method === "POST" && action === "claim") {
      const existing = await env.DB.prepare("SELECT slug FROM oda_shops WHERE slug = ?").bind(slug).first();
      if (existing) {
        const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM oda_products WHERE shop_slug = ?").bind(slug).first();
        return reply({ ok: true, existing: true, productCount: Number(count?.total || 0) });
      }
      const shop = body.shop || {};
      await env.DB.prepare("INSERT INTO oda_shops (slug,name,bio,location,hours,whatsapp,delivery_fee,bank_details,pin_salt,pin_hash,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(slug, String(shop.name || "My Shop").slice(0,120), String(shop.bio || "").slice(0,1000), String(shop.location || "").slice(0,180), String(shop.hours || "").slice(0,120), String(shop.whatsapp || "").replace(/[^0-9+]/g,"").slice(0,24), Math.max(0, Number(shop.deliveryFee || 0)), String(shop.bankDetails || "").slice(0,240), "", "", now, now).run();
      return reply({ ok: true, existing: false }, 201);
    }

    if (request.method === "PATCH" && action === "orders" && productId) {
      const status = String(body.status || "");
      const allowedStatuses = ["new", "confirmed", "processing", "ready", "completed", "cancelled"];
      if (!allowedStatuses.includes(status)) return reply({ error: "Choose a valid order status." }, 400);
      const now = Date.now();
      const updateOrder = env.DB.prepare(`
        UPDATE oda_orders
        SET status=?, updated_at=?,
            stock_deducted_at=CASE
              WHEN ?='completed' AND status!='completed' AND stock_deducted_at IS NULL THEN ?
              ELSE stock_deducted_at
            END
        WHERE id=? AND shop_slug=?
          AND (?!='completed' OR status='completed' OR stock_deducted_at IS NOT NULL OR NOT EXISTS (
            SELECT 1
            FROM (
              SELECT CAST(json_extract(item.value,'$.productId') AS TEXT) AS product_id,
                     SUM(CAST(json_extract(item.value,'$.quantity') AS INTEGER)) AS requested
              FROM json_each(oda_orders.items_json) item
              WHERE json_extract(item.value,'$.productId') IS NOT NULL
              GROUP BY CAST(json_extract(item.value,'$.productId') AS TEXT)
            ) requested
            JOIN oda_products p ON p.id=requested.product_id AND p.shop_slug=oda_orders.shop_slug
            WHERE p.stock_quantity IS NOT NULL AND p.stock_quantity < requested.requested
          ))
      `).bind(status, now, status, now, productId, slug, status);
      const deductStock = env.DB.prepare(`
        UPDATE oda_products
        SET stock_quantity = stock_quantity - (
          SELECT SUM(CAST(json_extract(item.value,'$.quantity') AS INTEGER))
          FROM oda_orders o, json_each(o.items_json) item
          WHERE o.id=? AND o.shop_slug=?
            AND CAST(json_extract(item.value,'$.productId') AS TEXT)=oda_products.id
        )
        WHERE shop_slug=? AND stock_quantity IS NOT NULL
          AND changes()=1
          AND EXISTS (
            SELECT 1 FROM oda_orders o
            WHERE o.id=? AND o.shop_slug=? AND o.status='completed' AND o.stock_deducted_at=?
          )
      `).bind(productId, slug, slug, productId, slug, now);
      const results = await env.DB.batch([updateOrder, deductStock]);
      if (!results[0]?.meta?.changes) {
        const existing = await env.DB.prepare("SELECT status FROM oda_orders WHERE id=? AND shop_slug=?").bind(productId, slug).first();
        if (!existing) return reply({ error: "Order not found." }, 404);
        if (status === "completed" && existing.status !== "completed") {
          return reply({ error: "This order cannot be completed because one or more tracked products do not have enough stock. Update the stock or contact the customer before completing it." }, 409);
        }
        return reply({ error: "The order status could not be updated. Refresh the order and try again." }, 409);
      }
      return reply({ ok: true, status, stockDeducted: status === "completed" && results[1]?.meta?.changes > 0 });
    }

    if (request.method === "PUT" && !action) {
      const shop = body.shop || {};
      await env.DB.prepare("UPDATE oda_shops SET name=?,bio=?,location=?,hours=?,whatsapp=?,delivery_fee=?,bank_details=?,updated_at=? WHERE slug=?")
        .bind(String(shop.name || "My Shop").slice(0,120), String(shop.bio || "").slice(0,1000), String(shop.location || "").slice(0,180), String(shop.hours || "").slice(0,120), String(shop.whatsapp || "").replace(/[^0-9+]/g,"").slice(0,24), Math.max(0, Number(shop.deliveryFee || 0)), String(shop.bankDetails || "").slice(0,240), now, slug).run();
      return reply({ ok: true });
    }

    if (action === "products" && request.method === "POST") {
      const id = crypto.randomUUID();
      const image = String(body.image || "");
      if (!/^https:\/\//i.test(image)) return reply({ error: "A valid secure product image URL is required." }, 400);
      const stockQuantity = body.stockQuantity == null || body.stockQuantity === "" ? null : Number(body.stockQuantity);
      if (stockQuantity !== null && (!Number.isInteger(stockQuantity) || stockQuantity < 0 || stockQuantity > 1000000)) return reply({ error: "Enter a whole stock quantity from 0 to 1,000,000, or leave it blank to skip tracking." }, 400);
      await env.DB.prepare("INSERT INTO oda_products (id,shop_slug,name,category,price,note,image_url,media_type,created_at,stock_quantity,is_available) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .bind(id, slug, String(body.name || "New Product").slice(0,160), String(body.category || "Other").slice(0,60), Math.max(0, Number(body.price || 0)), String(body.note || "").slice(0,300), image.slice(0,2000), body.mediaType === "video" ? "video" : "image", now, stockQuantity, stockQuantity === 0 ? 0 : 1).run();
      return reply({ ok: true, product: { id } }, 201);
    }

    if (action === "products" && productId && request.method === "PUT") {
      const productName = String(body.name || "").trim().slice(0,160);
      const placeholderName = !productName || /^(?:whatsapp image|img[_ -]?\\d|file(?:[\\s_-]|$)|image(?:[\\s_-]|$)|video(?:[\\s_-]|$)|\\d{8,})/i.test(productName) || /^[\\d\\s_-]+$/.test(productName);
      const available = body.available !== false;
      if (available && placeholderName) return reply({ error: "Add the real product name before making this item available. Camera filenames cannot be used as product names." }, 400);
      const price = Number(body.price);
      if (!Number.isFinite(price) || price < 0) return reply({ error: "Enter a valid product price." }, 400);
      const stockQuantity = body.stockQuantity == null || body.stockQuantity === "" ? null : Number(body.stockQuantity);
      if (stockQuantity !== null && (!Number.isInteger(stockQuantity) || stockQuantity < 0 || stockQuantity > 1000000)) return reply({ error: "Enter a whole stock quantity from 0 to 1,000,000, or leave it blank to skip tracking." }, 400);
      const finalAvailable = available && stockQuantity !== 0;
      const result = await env.DB.prepare("UPDATE oda_products SET name=?,category=?,price=?,note=?,is_available=?,stock_quantity=? WHERE id=? AND shop_slug=?")
        .bind(productName || "New Product", String(body.category || "Other").slice(0,60), price, String(body.note || "").slice(0,300), finalAvailable ? 1 : 0, stockQuantity, productId, slug).run();
      if (!result.meta?.changes) return reply({ error: "Product not found in this shop." }, 404);
      return reply({ ok: true });
    }

    if (action === "products" && productId && request.method === "DELETE") {
      await env.DB.prepare("DELETE FROM oda_products WHERE id=? AND shop_slug=?").bind(productId, slug).run();
      return reply({ ok: true });
    }

    return reply({ error: "Route not found." }, 404);
  } catch (error) {
    console.error("Shop API route error:", error);
    return reply({ error: "The shop service could not complete this request." }, 500);
  }
}
