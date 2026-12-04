const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json; charset=utf-8",
};

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: cors });
}

function cleanSlug(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 80);
}

async function pinHash(pin, salt) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: enc.encode(salt), iterations: 120000, hash: "SHA-256" }, material, 256);
  return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, "0")).join("");
}

async function authorize(db, slug, pin) {
  if (typeof pin !== "string" || pin.length < 6 || pin.length > 64) return false;
  const shop = await db.prepare("SELECT pin_salt, pin_hash FROM oda_shops WHERE slug = ?").bind(slug).first();
  if (!shop) return false;
  const candidate = await pinHash(pin, shop.pin_salt);
  return candidate === shop.pin_hash;
}

function safeShop(row) {
  if (!row) return null;
  const { pin_salt, pin_hash, ...shop } = row;
  return {
    slug: shop.slug, name: shop.name, bio: shop.bio || "", location: shop.location || "",
    hours: shop.hours || "", whatsapp: shop.whatsapp || "", deliveryFee: Number(shop.delivery_fee || 0),
    bankDetails: shop.bank_details || ""
  };
}

function safeProduct(row) {
  return {
    id: row.id, name: row.name, category: row.category || "Other", price: Number(row.price || 0),
    note: row.note || "", image: row.image_url, mediaType: row.media_type || "image"
  };
}

export async function onRequest(context) {
  const { request, env, params } = context;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (!env.DB) return reply({ error: "Database binding DB is not configured." }, 503);

  const segments = Array.isArray(params.path) ? params.path : String(params.path || "").split("/").filter(Boolean);
  const slug = cleanSlug(segments[0]);
  const action = segments[1] || "";
  const productId = segments[2] || "";
  if (!slug) return reply({ error: "A valid shop slug is required." }, 400);

  try {
    if (request.method === "GET" && !action) {
      const shop = await env.DB.prepare("SELECT * FROM oda_shops WHERE slug = ?").bind(slug).first();
      if (!shop) return reply({ shop: null, products: [] });
      const { results } = await env.DB.prepare("SELECT * FROM oda_products WHERE shop_slug = ? ORDER BY created_at DESC").bind(slug).all();
      return reply({ shop: safeShop(shop), products: results.map(safeProduct) });
    }

    const body = await request.json().catch(() => ({}));
    const now = Date.now();

    if (request.method === "POST" && action === "claim") {
      const pin = String(body.pin || "");
      if (pin.length < 6 || pin.length > 64) return reply({ error: "Choose a vendor PIN between 6 and 64 characters." }, 400);
      const existing = await env.DB.prepare("SELECT slug FROM oda_shops WHERE slug = ?").bind(slug).first();
      if (existing) {
        if (!(await authorize(env.DB, slug, pin))) return reply({ error: "That vendor PIN is incorrect." }, 401);
        const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM oda_products WHERE shop_slug = ?").bind(slug).first();
        return reply({ ok: true, existing: true, productCount: Number(count?.total || 0) });
      }
      const shop = body.shop || {};
      const salt = crypto.randomUUID();
      const hash = await pinHash(pin, salt);
      await env.DB.prepare("INSERT INTO oda_shops (slug,name,bio,location,hours,whatsapp,delivery_fee,bank_details,pin_salt,pin_hash,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(slug, String(shop.name || "My Shop").slice(0,120), String(shop.bio || "").slice(0,1000), String(shop.location || "").slice(0,180), String(shop.hours || "").slice(0,120), String(shop.whatsapp || "").replace(/[^0-9+]/g,"").slice(0,24), Math.max(0, Number(shop.deliveryFee || 0)), String(shop.bankDetails || "").slice(0,240), salt, hash, now, now).run();
      return reply({ ok: true, existing: false }, 201);
    }

    if (request.method === "PUT" && !action) {
      if (!(await authorize(env.DB, slug, body.pin))) return reply({ error: "Vendor PIN required or incorrect." }, 401);
      const shop = body.shop || {};
      await env.DB.prepare("UPDATE oda_shops SET name=?,bio=?,location=?,hours=?,whatsapp=?,delivery_fee=?,bank_details=?,updated_at=? WHERE slug=?")
        .bind(String(shop.name || "My Shop").slice(0,120), String(shop.bio || "").slice(0,1000), String(shop.location || "").slice(0,180), String(shop.hours || "").slice(0,120), String(shop.whatsapp || "").replace(/[^0-9+]/g,"").slice(0,24), Math.max(0, Number(shop.deliveryFee || 0)), String(shop.bankDetails || "").slice(0,240), now, slug).run();
      return reply({ ok: true });
    }

    if (action === "products" && request.method === "POST") {
      if (!(await authorize(env.DB, slug, body.pin))) return reply({ error: "Vendor PIN required or incorrect." }, 401);
      const id = crypto.randomUUID();
      const image = String(body.image || "");
      if (!/^https:\/\//i.test(image)) return reply({ error: "A valid secure product image URL is required." }, 400);
      await env.DB.prepare("INSERT INTO oda_products (id,shop_slug,name,category,price,note,image_url,media_type,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(id, slug, String(body.name || "New Product").slice(0,160), String(body.category || "Other").slice(0,60), Math.max(0, Number(body.price || 0)), String(body.note || "").slice(0,300), image.slice(0,2000), body.mediaType === "video" ? "video" : "image", now).run();
      return reply({ ok: true, product: { id } }, 201);
    }

    if (action === "products" && productId && request.method === "PUT") {
      if (!(await authorize(env.DB, slug, body.pin))) return reply({ error: "Vendor PIN required or incorrect." }, 401);
      await env.DB.prepare("UPDATE oda_products SET name=?,category=?,price=?,note=? WHERE id=? AND shop_slug=?")
        .bind(String(body.name || "New Product").slice(0,160), String(body.category || "Other").slice(0,60), Math.max(0, Number(body.price || 0)), String(body.note || "").slice(0,300), productId, slug).run();
      return reply({ ok: true });
    }

    if (action === "products" && productId && request.method === "DELETE") {
      if (!(await authorize(env.DB, slug, body.pin))) return reply({ error: "Vendor PIN required or incorrect." }, 401);
      await env.DB.prepare("DELETE FROM oda_products WHERE id=? AND shop_slug=?").bind(productId, slug).run();
      return reply({ ok: true });
    }

    return reply({ error: "Route not found." }, 404);
  } catch (error) {
    return reply({ error: "The shop service could not complete this request." }, 500);
  }
}
