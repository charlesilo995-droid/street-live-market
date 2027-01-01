const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB) return json({ error: "Feedback is temporarily unavailable. Please try again later." }, 503);
    const origin = request.headers.get("Origin");
    if (origin && origin !== new URL(request.url).origin) return json({ error: "Request not allowed." }, 403);
    const body = await request.json().catch(() => ({}));
    // Quiet honeypot for basic bots. No customer identity or IP address is stored.
    if (String(body.website || "").trim()) return json({ ok: true, message: "Thank you for your feedback." }, 201);
    const rating = Number(body.rating);
    const topic = String(body.topic || "").trim().slice(0, 50);
    const message = String(body.message || "").trim().slice(0, 1000);
    const topics = ["Shopping experience", "Website or technical issue", "Vendor or shop concern", "Suggestion"];
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json({ error: "Please choose a rating from 1 to 5." }, 400);
    if (!topics.includes(topic)) return json({ error: "Please choose a feedback topic." }, 400);
    if (message.length < 8) return json({ error: "Please add at least 8 characters so we understand your feedback." }, 400);
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO oda_customer_feedback (id,rating,topic,message,status,created_at) VALUES (?,?,?,?,'new',?)")
      .bind(id, rating, topic, message, Date.now()).run();
    return json({ ok: true, message: "Thank you. Your feedback has been received." }, 201);
  } catch (error) {
    console.error("Customer feedback submission failed:", error);
    return json({ error: "We could not save your feedback right now. Please try again." }, 500);
  }
}

export async function onRequestGet() {
  return json({ error: "Method not allowed." }, 405);
}