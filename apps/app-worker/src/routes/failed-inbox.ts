import { Hono } from "hono";
import PostalMime, { type Attachment } from "postal-mime";
import { addDateFilter, ApiError, asRecord, empty, ok, paged, pageParams } from "../http.js";
import { type FailedRow, mapFailed } from "../mappers.js";
import { sanitizeEmailHtml } from "../sanitize.js";
import type { AppBindings } from "../types.js";

export const failedInboxRoutes = new Hono<AppBindings>();
const STATUSES = ["unread", "read", "archived"] as const;

failedInboxRoutes.get("/failed-inbox", async (c) => {
  const url = new URL(c.req.url);
  const { page, limit, offset } = pageParams(url);
  const clauses: string[] = [];
  const bindings: unknown[] = [];
  const q = url.searchParams.get("q")?.trim();
  if (q) {
    clauses.push(
      "(rcpt_to LIKE ? OR mail_from LIKE ? OR header_from LIKE ? OR subject LIKE ? OR error_summary LIKE ?)",
    );
    bindings.push(...Array(5).fill(`%${q}%`));
  }
  const status = url.searchParams.get("status");
  if (status && STATUSES.includes(status as never)) {
    clauses.push("status = ?");
    bindings.push(status);
  }
  addDateFilter(url, "from", "received_at >= ?", clauses, bindings);
  addDateFilter(url, "to", "received_at <= ?", clauses, bindings);
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const [rows, count] = await Promise.all([
    c.env.DB.prepare(
      `SELECT * FROM failed_inbox_items ${where} ORDER BY received_at DESC LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, limit, offset)
      .all<FailedRow>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS count FROM failed_inbox_items ${where}`)
      .bind(...bindings)
      .first<{ count: number }>(),
  ]);
  return ok(c, paged(rows.results.map(mapFailed), page, limit, count?.count ?? 0));
});

failedInboxRoutes.get("/failed-inbox/:id/raw", async (c) => {
  const item = await getItem(c.env.DB, c.req.param("id"));
  const object = await c.env.FAILED_MAILS.get(item.r2Key);
  if (!object) throw new ApiError(404, "RAW_MAIL_NOT_FOUND", "Raw message was not found.");
  const stamp = item.receivedAt.replace(/[-:T]/g, "").slice(0, 14);
  return new Response(object.body, {
    headers: {
      "Content-Type": "message/rfc822",
      "Content-Disposition": `attachment; filename="failed-mail-${stamp}-${item.id.slice(-6)}.eml"`,
    },
  });
});

failedInboxRoutes.get("/failed-inbox/:id/attachments/:index", async (c) => {
  const item = await getItem(c.env.DB, c.req.param("id"));
  const index = Number(c.req.param("index"));
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new ApiError(400, "INVALID_ATTACHMENT", "Invalid attachment index.");
  }
  const object = await c.env.FAILED_MAILS.get(item.r2Key);
  if (!object) throw new ApiError(404, "RAW_MAIL_NOT_FOUND", "Raw message was not found.");
  const parsed = await PostalMime.parse(await object.arrayBuffer());
  const attachment = parsed.attachments[index];
  if (!attachment) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment was not found.");

  return new Response(attachmentBody(attachment.content), {
    headers: {
      "Content-Type": attachment.mimeType || "application/octet-stream",
      "Content-Disposition": contentDisposition(
        attachment.filename ?? `attachment-${index + 1}`,
        c.req.query("inline") === "1" &&
          ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].includes(
            attachment.mimeType,
          ),
      ),
      "Content-Length": String(contentLength(attachment.content)),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
    },
  });
});

failedInboxRoutes.get("/failed-inbox/:id", async (c) => {
  const item = await getItem(c.env.DB, c.req.param("id"));
  const object = await c.env.FAILED_MAILS.get(item.r2Key);
  if (!object) throw new ApiError(404, "RAW_MAIL_NOT_FOUND", "Raw message was not found.");
  const parsed = await PostalMime.parse(await object.arrayBuffer());
  const { html: sanitized, hasExternalImages } = parsed.html
    ? sanitizeEmailHtml(parsed.html, parsed.attachments, item.id)
    : { html: null, hasExternalImages: false };
  if (item.status === "unread")
    await c.env.DB.prepare(
      "UPDATE failed_inbox_items SET status = 'read', updated_at = ? WHERE id = ?",
    )
      .bind(new Date().toISOString(), item.id)
      .run();
  return ok(c, {
    ...item,
    status: item.status === "unread" ? "read" : item.status,
    body: {
      text: parsed.text ?? null,
      html: sanitized,
      hasExternalImages,
      attachments: parsed.attachments.map((attachment, index) => ({
        index,
        filename: attachment.filename ?? `attachment-${index + 1}`,
        mimeType: attachment.mimeType,
        size: contentLength(attachment.content),
        disposition: attachment.disposition,
        related: attachment.related ?? false,
      })),
      headers: parsed.headers.map((header) => ({ key: header.key, value: header.value })),
    },
  });
});

failedInboxRoutes.patch("/failed-inbox/:id", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  if (typeof body.status !== "string" || !STATUSES.includes(body.status as never))
    throw new ApiError(400, "INVALID_STATUS", "Invalid failed inbox status.");
  const result = await c.env.DB.prepare(
    "UPDATE failed_inbox_items SET status = ?, updated_at = ? WHERE id = ?",
  )
    .bind(body.status, new Date().toISOString(), c.req.param("id"))
    .run();
  if (!result.meta.changes)
    throw new ApiError(404, "FAILED_ITEM_NOT_FOUND", "Failed inbox item not found.");
  return ok(c, { updated: true });
});

failedInboxRoutes.delete("/failed-inbox/:id", async (c) => {
  const item = await getItem(c.env.DB, c.req.param("id"));
  await c.env.FAILED_MAILS.delete(item.r2Key);
  await c.env.DB.prepare("DELETE FROM failed_inbox_items WHERE id = ?").bind(item.id).run();
  return empty(c);
});

async function getItem(db: D1Database, id: string) {
  const row = await db
    .prepare("SELECT * FROM failed_inbox_items WHERE id = ?")
    .bind(id)
    .first<FailedRow>();
  if (!row) throw new ApiError(404, "FAILED_ITEM_NOT_FOUND", "Failed inbox item not found.");
  return mapFailed(row);
}

function attachmentBody(content: Attachment["content"]): BodyInit {
  if (content instanceof ArrayBuffer || typeof content === "string") return content;
  return new Uint8Array(content).buffer as ArrayBuffer;
}

function contentLength(content: Attachment["content"]): number {
  if (typeof content === "string") return new TextEncoder().encode(content).byteLength;
  return content.byteLength;
}

function contentDisposition(filename: string, inline: boolean): string {
  const safeFilename = filename.replace(/["\\\r\n]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  const encodedFilename = encodeURIComponent(filename).replace(
    /[()']/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? "inline" : "attachment"}; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}`;
}
