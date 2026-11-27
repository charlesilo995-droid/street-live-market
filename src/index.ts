export interface Env {
  DB: D1Database;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      // 1. Get feed posts
      if (pathname === "/api/posts" && request.method === "GET") {
        const { results } = await env.DB
          .prepare("SELECT * FROM posts ORDER BY created_at DESC LIMIT 50")
          .all();
        return json({ posts: results });
      }

      // 2. Create a post
      if (pathname === "/api/posts" && request.method === "POST") {
        const body = await request.json<{
          authorId: string;
          caption: string;
          mediaUrl?: string;
        }>();
        if (!body.authorId || !body.caption?.trim()) {
          return json({ error: "authorId and caption are required" }, 400);
        }
        const id = crypto.randomUUID();
        const now = Date.now();
        await env.DB
          .prepare(
            "INSERT INTO posts (id, author_id, caption, media_url, views_count, likes_count, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)"
          )
          .bind(id, body.authorId, body.caption.trim(), body.mediaUrl || "", now)
          .run();
        return json({ id, status: "created" }, 201);
      }

      // 3. Increment real view count on a post
      if (pathname === "/api/posts/view" && request.method === "POST") {
        const { postId } = await request.json<{ postId: string }>();
        if (!postId) return json({ error: "postId is required" }, 400);
        await env.DB
          .prepare("UPDATE posts SET views_count = views_count + 1 WHERE id = ?")
          .bind(postId)
          .run();
        const row = await env.DB
          .prepare("SELECT id, views_count FROM posts WHERE id = ?")
          .bind(postId)
          .first();
        return json({ post: row });
      }

      // 4. Marketplace: list or create items
      if (pathname === "/api/market" && request.method === "GET") {
        const { results } = await env.DB
          .prepare("SELECT * FROM market_items ORDER BY created_at DESC LIMIT 50")
          .all();
        return json({ items: results });
      }

      if (pathname === "/api/market" && request.method === "POST") {
        const body = await request.json<{
          sellerId: string;
          title: string;
          price: number;
          imageUrl?: string;
        }>();
        if (!body.sellerId || !body.title?.trim() || typeof body.price !== "number") {
          return json({ error: "sellerId, title, and numeric price are required" }, 400);
        }
        const id = crypto.randomUUID();
        const now = Date.now();
        await env.DB
          .prepare(
            "INSERT INTO market_items (id, seller_id, title, price, image_url, stock_status, created_at) VALUES (?, ?, ?, ?, ?, 'available', ?)"
          )
          .bind(id, body.sellerId, body.title.trim(), Math.round(body.price), body.imageUrl || "", now)
          .run();
        return json({ id, status: "listed" }, 201);
      }

      // 5. Chat: fetch conversation or send message
      if (pathname === "/api/messages" && request.method === "GET") {
        const userA = url.searchParams.get("userA") || "";
        const userB = url.searchParams.get("userB") || "";
        const { results } = await env.DB
          .prepare(
            `SELECT * FROM messages
             WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
             ORDER BY created_at ASC LIMIT 100`
          )
          .bind(userA, userB, userB, userA)
          .all();
        return json({ messages: results });
      }

      if (pathname === "/api/messages" && request.method === "POST") {
        const body = await request.json<{
          senderId: string;
          receiverId: string;
          body: string;
        }>();
        if (!body.senderId || !body.receiverId || !body.body?.trim()) {
          return json({ error: "senderId, receiverId, and body are required" }, 400);
        }
        const id = crypto.randomUUID();
        const now = Date.now();
        await env.DB
          .prepare(
            "INSERT INTO messages (id, sender_id, receiver_id, body, created_at) VALUES (?, ?, ?, ?, ?)"
          )
          .bind(id, body.senderId, body.receiverId, body.body.trim(), now)
          .run();
        return json({ id, status: "sent" }, 201);
      }

      // 6. Live sessions: start or list active rooms
      if (pathname === "/api/live" && request.method === "GET") {
        const { results } = await env.DB
          .prepare("SELECT * FROM live_sessions WHERE stream_status = 'live' ORDER BY started_at DESC")
          .all();
        return json({ sessions: results });
      }

      if (pathname === "/api/live" && request.method === "POST") {
        const body = await request.json<{ hostId: string; title: string }>();
        if (!body.hostId || !body.title?.trim()) {
          return json({ error: "hostId and title are required" }, 400);
        }
        const id = crypto.randomUUID();
        const now = Date.now();
        await env.DB
          .prepare(
            "INSERT INTO live_sessions (id, host_id, title, stream_status, viewer_count, started_at) VALUES (?, ?, ?, 'live', 1, ?)"
          )
          .bind(id, body.hostId, body.title.trim(), now)
          .run();
        return json({ id, status: "live" }, 201);
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      console.error("Worker error:", err);
      return json({ error: "Internal server error" }, 500);
    }
  },
};
