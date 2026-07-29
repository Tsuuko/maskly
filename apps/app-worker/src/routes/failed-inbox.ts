import { Hono } from "hono";
import PostalMime, { type Attachment } from "postal-mime";
import sanitizeHtml from "sanitize-html";
import { ApiError, asRecord, empty, ok, paged, pageParams } from "../http.js";
import { type FailedRow, mapFailed } from "../mappers.js";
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
  for (const [parameter, operator] of [
    ["from", ">="],
    ["to", "<="],
  ] as const) {
    const value = url.searchParams.get(parameter);
    if (value && !Number.isNaN(new Date(value).valueOf())) {
      clauses.push(`received_at ${operator} ?`);
      bindings.push(new Date(value).toISOString());
    }
  }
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
        c.req.query("inline") === "1" && attachment.mimeType.startsWith("image/"),
      ),
      "Content-Length": String(contentLength(attachment.content)),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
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

export function sanitizeEmailHtml(
  html: string,
  attachments: Attachment[],
  itemId: string,
): { html: string; hasExternalImages: boolean } {
  const contentIdToIndex = new Map(
    attachments
      .map((attachment, index) => {
        const contentId = attachment.contentId?.replace(/^<|>$/g, "").trim().toLowerCase();
        return contentId ? [contentId, index] : null;
      })
      .filter((value): value is [string, number] => value !== null),
  );
  const sanitized = sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat(["img"]),
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      "*": ["align", "bgcolor", "height", "style", "valign", "width"],
      a: ["href", "name", "rel", "target"],
      img: ["alt", "data-external-src", "height", "src", "title", "width"],
    },
    allowedStyles: {
      "*": {
        background: [/^(?!.*url\s*\().{0,500}$/i],
        "background-color": [/^(?!.*url\s*\().{0,200}$/i],
        border: [/^.{0,200}$/],
        "border-collapse": [/^collapse$/, /^separate$/],
        color: [/^.{0,200}$/],
        display: [/^.{0,80}$/],
        "font-family": [/^.{0,200}$/],
        "font-size": [/^.{0,80}$/],
        "font-weight": [/^.{0,80}$/],
        height: [/^.{0,80}$/],
        "line-height": [/^.{0,80}$/],
        margin: [/^.{0,120}$/],
        padding: [/^.{0,120}$/],
        "text-align": [/^.{0,80}$/],
        "text-decoration": [/^.{0,120}$/],
        "vertical-align": [/^.{0,80}$/],
        width: [/^.{0,80}$/],
      },
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    disallowedTagsMode: "discard",
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noreferrer noopener", target: "_blank" }),
      img: (_tagName, attributes) => {
        const source = attributes.src?.trim();
        if (!source) return { tagName: "img", attribs: attributes };
        if (source.toLowerCase().startsWith("cid:")) {
          const contentId = decodeContentId(source.slice(4));
          const index = contentId ? contentIdToIndex.get(contentId) : undefined;
          if (index !== undefined) {
            return {
              tagName: "img",
              attribs: {
                ...attributes,
                src: `/api/failed-inbox/${encodeURIComponent(itemId)}/attachments/${index}?inline=1`,
              },
            };
          }
        }
        if (/^(?:https?:)?\/\//i.test(source)) {
          const { src: _src, ...rest } = attributes;
          return { tagName: "img", attribs: { ...rest, "data-external-src": source } };
        }
        const { src: _src, ...rest } = attributes;
        return { tagName: "img", attribs: rest };
      },
    },
  });
  return { html: sanitized, hasExternalImages: /data-external-src=/i.test(sanitized) };
}

function decodeContentId(value: string): string | null {
  try {
    return decodeURIComponent(value.replace(/^<|>$/g, "").trim()).toLowerCase();
  } catch {
    return value.replace(/^<|>$/g, "").trim().toLowerCase() || null;
  }
}

function attachmentBody(content: Attachment["content"]): BodyInit {
  if (content instanceof ArrayBuffer || typeof content === "string") return content;
  const bytes = new Uint8Array(content.byteLength);
  bytes.set(content);
  return bytes.buffer;
}

function contentLength(content: Attachment["content"]): number {
  if (typeof content === "string") return new TextEncoder().encode(content).byteLength;
  return content instanceof ArrayBuffer ? content.byteLength : content.byteLength;
}

function contentDisposition(filename: string, inline: boolean): string {
  const safeFilename = filename.replace(/["\\\r\n]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  const encodedFilename = encodeURIComponent(filename).replace(
    /[()']/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? "inline" : "attachment"}; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}`;
}
