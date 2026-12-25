import type { Attachment } from "postal-mime";
import sanitizeHtml from "sanitize-html";

const A_TRANSFORM = sanitizeHtml.simpleTransform("a", {
  rel: "noreferrer noopener",
  target: "_blank",
});

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: sanitizeHtml.defaults.allowedTags.concat(["img"]),
  allowedAttributes: {
    ...sanitizeHtml.defaults.allowedAttributes,
    "*": ["align", "bgcolor", "height", "style", "valign", "width"],
    a: ["href", "name", "rel", "target"],
    img: ["alt", "data-external-src", "height", "src", "title", "width"],
  },
  allowedStyles: {
    "*": {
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
};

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
    ...SANITIZE_OPTIONS,
    transformTags: {
      a: A_TRANSFORM,
      img: (_tagName, attributes) => {
        // The client promotes data-external-src to src, so drop any copy that
        // came from the email; only this transform may set it.
        const { "data-external-src": _external, ...attribs } = attributes;
        const source = attribs.src?.trim();
        if (!source) return { tagName: "img", attribs };
        if (source.toLowerCase().startsWith("cid:")) {
          const contentId = decodeContentId(source.slice(4));
          const index = contentId ? contentIdToIndex.get(contentId) : undefined;
          if (index !== undefined) {
            return {
              tagName: "img",
              attribs: {
                ...attribs,
                src: `/api/failed-inbox/${encodeURIComponent(itemId)}/attachments/${index}?inline=1`,
              },
            };
          }
        }
        if (/^(?:https?:)?\/\//i.test(source)) {
          const { src: _src, ...rest } = attribs;
          return { tagName: "img", attribs: { ...rest, "data-external-src": source } };
        }
        const { src: _src, ...rest } = attribs;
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
