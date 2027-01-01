function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const slug = url.searchParams.get("shop");
  const response = await context.next();

  if (!slug || !/^[a-z0-9-]{3,80}$/i.test(slug) ||
      (url.pathname !== "/" && url.pathname !== "/index.html") ||
      !response.headers.get("content-type")?.includes("text/html") ||
      !context.env.DB) return response;

  try {
    const shop = await context.env.DB.prepare(
      "SELECT name,bio FROM oda_shops WHERE slug=? LIMIT 1"
    ).bind(slug).first();
    if (!shop) return response;

    const name = String(shop.name || "Online shop").trim();
    const title = name + " | WhatsApp ODA";
    const bio = String(shop.bio || "").trim();
    const description = (bio || "Browse products and order directly from this shop on WhatsApp.") +
      " Shop " + name + " on WhatsApp ODA.";
    const canonical = url.origin + "/?shop=" + encodeURIComponent(slug);
    let html = await response.text();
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
    html = html.replace(/<link\\s+rel=["']canonical["']\\s+href=["'][^"']*["']\\s*\\/?\\s*>/i,
      '<link rel="canonical" href="' + escapeHtml(canonical) + '" />');
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    headers.delete("etag");
    headers.set("cache-control", "no-store");
    return new Response(html, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    console.error("Shop social preview generation failed:", error);
    const privateView = url.searchParams.has("dashboard") ||
    url.searchParams.has("ref") || url.searchParams.has("reset");
  if (privateView && response.headers.get("content-type")?.includes("text/html")) {
    try {
      let html = await response.text();
      html = html.replace(/<meta\\s+name=["']robots["'][^>]*>/i,
        '<meta name="robots" content="noindex,follow" />');
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      headers.delete("content-encoding");
      headers.delete("etag");
      headers.set("cache-control", "no-store");
      return new Response(html, { status: response.status, statusText: response.statusText, headers });
    } catch (error) {
      console.error("Private view indexing protection failed:", error);
    }
  }
  return response;
  }
}
