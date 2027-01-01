function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const response = await context.next();
  if (!response.headers.get("content-type")?.includes("text/html")) return response;

  const privateView = url.searchParams.has("dashboard") ||
    url.searchParams.has("ref") || url.searchParams.has("reset");
  const slug = url.searchParams.get("shop");
  const validShopPage = slug && /^[a-z0-9-]{3,80}$/i.test(slug) &&
    (url.pathname === "/" || url.pathname === "/index.html") && context.env.DB;

  if (!privateView && !validShopPage) return response;

  try {
    let html = await response.text();

    if (privateView) {
      html = html.replace(/<meta\s+name=["']robots["'][^>]*>/i,
        '<meta name="robots" content="noindex,follow" />');
    }

    if (validShopPage) {
      const shop = await context.env.DB.prepare(
        "SELECT name,bio FROM oda_shops WHERE slug=? LIMIT 1"
      ).bind(slug).first();
      if (shop) {
        const name = String(shop.name || "Online shop").trim();
        const title = name + " | WhatsApp ODA";
        const bio = String(shop.bio || "").trim();
        const description = (bio || "Browse products and order directly from this shop on WhatsApp.") +
          " Shop " + name + " on WhatsApp ODA.";
        const canonical = url.origin + "/?shop=" + encodeURIComponent(slug);
        const replaceMeta = (pattern, replacement) => {
          if (pattern.test(html)) html = html.replace(pattern, replacement);
        };
        replaceMeta(/<title>[^<]*<\/title>/i, "<title>" + escapeHtml(title) + "</title>");
        replaceMeta(/<meta\s+property=["']og:title["']\s+content=["'][^"']*["']\s*\/?\s*>/i,
          '<meta property="og:title" content="' + escapeHtml(title) + '" />');
        replaceMeta(/<meta\s+property=["']og:description["']\s+content=["'][^"']*["']\s*\/?\s*>/i,
          '<meta property="og:description" content="' + escapeHtml(description) + '" />');
        replaceMeta(/<meta\s+name=["']twitter:title["']\s+content=["'][^"']*["']\s*\/?\s*>/i,
          '<meta name="twitter:title" content="' + escapeHtml(title) + '" />');
        replaceMeta(/<meta\s+name=["']twitter:description["']\s+content=["'][^"']*["']\s*\/?\s*>/i,
          '<meta name="twitter:description" content="' + escapeHtml(description) + '" />');
        replaceMeta(/<meta\s+name=["']description["']\s+content=["'][^"']*["']\s*\/?\s*>/i,
          '<meta name="description" content="' + escapeHtml(description) + '" />');
        replaceMeta(/<meta\s+property=["']og:url["']\s+content=["'][^"']*["']\s*\/?\s*>/i,
          '<meta property="og:url" content="' + escapeHtml(canonical) + '" />');
        replaceMeta(/<link\s+rel=["']canonical["']\s+href=["'][^"']*["']\s*\/?\s*>/i,
          '<link rel="canonical" href="' + escapeHtml(canonical) + '" />');
      }
    }

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    headers.delete("etag");
    headers.set("cache-control", "no-store");
    return new Response(html, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    console.error("SEO metadata middleware failed:", error);
    return response;
  }
}
