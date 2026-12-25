import type { FailedInboxDetail } from "@maskly/shared";
import { Hono } from "hono";
import PostalMime, { type Attachment } from "postal-mime";
import { addDateFilter, ApiError, asRecord, empty, ok, paged, pageParams } from "../http.js";
import { type FailedRow, mapFailed } from "../mappers.js";
import { sanitizeEmailHtml } from "../sanitize.js";
import type { AppBindings } from "../types.js";

export const failedInboxRoutes = new Hono<AppBindings>();
const STATUSES = ["unread", "read", "archived"] as const;

failedInboxRoutes.get("/failed-inbox", async (c) => {
  let url: URL;
  try {
    url = new URL(c.req.url);
  } catch {
    throw new ApiError(400, "INVALID_QUERY", "Invalid request URL.");
  }
  const { page, limit, offset } = pageParams(url);
  const clauses: string[] = [];
  const bindings: unknown[] = [];
  const q = url.searchParams.get("q")?.trim();
  if (q) {
    clauses.push(
      "(instr(lower(rcpt_to), lower(?)) > 0 OR instr(lower(mail_from), lower(?)) > 0 OR instr(lower(header_from), lower(?)) > 0 OR instr(lower(subject), lower(?)) > 0 OR instr(lower(error_summary), lower(?)) > 0)",
    );
    bindings.push(...Array(5).fill(q));
  }
  const status = url.searchParams.get("status");
  if (status && STATUSES.includes(status as never)) {
    clauses.push("status = ?");
    bindings.push(status);
  }
  addDateFilter(url, "from", "received_at", clauses, bindings);
  addDateFilter(url, "to", "received_at", clauses, bindings);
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
  const cacheKey = attachmentCacheKey(item.r2Key, index);
  const cached = await c.env.FAILED_MAILS.get(cacheKey);
  if (cached) {
    return attachmentResponse(
      cached.body,
      cached.httpMetadata?.contentType ?? "application/octet-stream",
      cached.customMetadata?.filename ?? `attachment-${index + 1}`,
      c.req.query("inline") === "1" &&
        isInlineImage(cached.httpMetadata?.contentType ?? "application/octet-stream"),
      cached.size,
    );
  }
  const object = await c.env.FAILED_MAILS.get(item.r2Key);
  if (!object) throw new ApiError(404, "RAW_MAIL_NOT_FOUND", "Raw message was not found.");
  const parsed = await PostalMime.parse(await object.arrayBuffer());
  const attachment = parsed.attachments[index];
  if (!attachment) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment was not found.");
  const filename = attachment.filename ?? `attachment-${index + 1}`;
  const mimeType = attachment.mimeType || "application/octet-stream";
  await cacheAttachment(c.env.FAILED_MAILS, cacheKey, attachment, filename, mimeType);
  return attachmentResponse(
    attachmentBody(attachment.content),
    mimeType,
    filename,
    c.req.query("inline") === "1" && isInlineImage(mimeType),
    contentLength(attachment.content),
  );
});

failedInboxRoutes.get("/failed-inbox/:id", async (c) => {
  const item = await getItem(c.env.DB, c.req.param("id"));
  const body = await readBody(c.env.FAILED_MAILS, item);
  if (item.status === "unread")
    await c.env.DB.prepare(
      "UPDATE failed_inbox_items SET status = 'read', updated_at = ? WHERE id = ? AND status = 'unread'",
    )
      .bind(new Date().toISOString(), item.id)
      .run();
  return ok(c, {
    ...item,
    status: item.status === "unread" ? "read" : item.status,
    body,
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
  try {
    await deleteAttachmentCache(c.env.FAILED_MAILS, item.r2Key);
  } catch (error) {
    console.error("Failed to delete cached attachments", error);
  }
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

function attachmentCacheKey(r2Key: string, index: number): string {
  return `${r2Key}.attachments/${index}`;
}

// Bump the suffix when the sanitizer or payload shape changes.
function bodyCacheKey(r2Key: string): string {
  return `${r2Key}.attachments/body-v1.json`;
}

async function readBody(
  bucket: R2Bucket,
  item: { id: string; r2Key: string },
): Promise<FailedInboxDetail["body"]> {
  const cached = await bucket.get(bodyCacheKey(item.r2Key));
  if (cached) {
    try {
      return (await cached.json()) as FailedInboxDetail["body"];
    } catch {
      // Fall through and rebuild from the raw message.
    }
  }
  const object = await bucket.get(item.r2Key);
  if (!object) throw new ApiError(404, "RAW_MAIL_NOT_FOUND", "Raw message was not found.");
  const parsed = await PostalMime.parse(await object.arrayBuffer());
  const { html: sanitized, hasExternalImages } = parsed.html
    ? sanitizeEmailHtml(parsed.html, parsed.attachments, item.id)
    : { html: null, hasExternalImages: false };
  const body: FailedInboxDetail["body"] = {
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
  };
  try {
    await bucket.put(bodyCacheKey(item.r2Key), JSON.stringify(body), {
      httpMetadata: { contentType: "application/json" },
    });
  } catch (error) {
    console.error("Failed to cache failed-mail body", error);
  }
  return body;
}

function isInlineImage(mimeType: string): boolean {
  return ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"].includes(
    mimeType.toLowerCase(),
  );
}

function attachmentResponse(
  content: BodyInit,
  mimeType: string,
  filename: string,
  inline: boolean,
  size: number,
): Response {
  return new Response(content, {
    headers: {
      "Content-Type": mimeType,
      "Content-Disposition": contentDisposition(filename, inline),
      "Content-Length": String(size),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
    },
  });
}

async function cacheAttachment(
  bucket: R2Bucket,
  key: string,
  attachment: Attachment,
  filename: string,
  mimeType: string,
): Promise<void> {
  try {
    await bucket.put(key, attachmentBody(attachment.content), {
      httpMetadata: { contentType: mimeType },
      customMetadata: { filename },
    });
  } catch (error) {
    console.error("Failed to cache parsed attachment", error);
  }
}

async function deleteAttachmentCache(bucket: R2Bucket, r2Key: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({
      prefix: `${r2Key}.attachments/`,
      ...(cursor ? { cursor } : {}),
    });
    if (page.objects.length) await bucket.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

function attachmentBody(content: Attachment["content"]): ArrayBuffer {
  if (content instanceof ArrayBuffer) return content;
  if (typeof content === "string") return new TextEncoder().encode(content).buffer;
  return new Uint8Array(content).buffer;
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
