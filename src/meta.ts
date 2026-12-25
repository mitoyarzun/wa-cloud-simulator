// The facts about the Cloud API that wa-cloud-simulator copies: the version, the limits, the errors.
// docs/COVERAGE.md records the source and the date of the check of each one.

import type { Category, StatusReason } from "./types.js";

/** The Graph API version of the documents that the authors read. A request with a different version gets a warning. */
export const GRAPH_VERSION = "v27.0";
/** The date of the last comparison with the Meta documents. */
export const CHECKED = "2026-12-15";

export const LIMITS = {
  textBody: 4096,
  interactiveBody: 1024,
  interactiveFooter: 60,
  interactiveHeaderText: 60,
  buttonTitle: 20,
  buttonId: 256,
  buttons: 3,
  ctaDisplayText: 20,
  /** The body of a list message. It is longer than the body of a button message. */
  listBody: 4096,
  /** The text of the button that opens a list. */
  listButton: 20,
  listSections: 10,
  /** The rows of all sections together. */
  listRows: 10,
  listSectionTitle: 24,
  listRowId: 200,
  listRowTitle: 24,
  listRowDescription: 72,
  caption: 1024,
  filename: 240,
  callbackData: 512,
  /** The digits of a phone number with its country code. */
  numberMin: 7,
  numberMax: 15,
  /** Seconds that the address of a media file stays valid after `GET /<media id>`. */
  mediaUrlSeconds: 300,
  /** Days that the media id of a message of a contact stays valid. */
  inboundMediaDays: 7,
  /** Days that the media id of an upload of the business stays valid. */
  uploadMediaDays: 30,
  /** Service messages with no charge, for each business number and each month. */
  freeServicePerMonth: 1000,
};

const KB = 1024, MB = 1024 * KB;

/** The file types that `POST /<phone number id>/media` accepts: the kind of message that can have the file, and the size limit. */
export const UPLOAD_TYPES: Record<string, { kind: "audio" | "document" | "image" | "sticker" | "video"; maxBytes: number }> = {
  "audio/aac": { kind: "audio", maxBytes: 16 * MB },
  "audio/amr": { kind: "audio", maxBytes: 16 * MB },
  "audio/mpeg": { kind: "audio", maxBytes: 16 * MB },
  "audio/mp4": { kind: "audio", maxBytes: 16 * MB },
  "audio/ogg": { kind: "audio", maxBytes: 16 * MB },
  "text/plain": { kind: "document", maxBytes: 100 * MB },
  "application/pdf": { kind: "document", maxBytes: 100 * MB },
  "application/msword": { kind: "document", maxBytes: 100 * MB },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { kind: "document", maxBytes: 100 * MB },
  "application/vnd.ms-excel": { kind: "document", maxBytes: 100 * MB },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { kind: "document", maxBytes: 100 * MB },
  "application/vnd.ms-powerpoint": { kind: "document", maxBytes: 100 * MB },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { kind: "document", maxBytes: 100 * MB },
  "image/jpeg": { kind: "image", maxBytes: 5 * MB },
  "image/png": { kind: "image", maxBytes: 5 * MB },
  // 500 KB is the limit of an animated sticker. That of a static one is 100 KB, and the sandbox does not read the file.
  "image/webp": { kind: "sticker", maxBytes: 500 * KB },
  "video/3gpp": { kind: "video", maxBytes: 16 * MB },
  "video/mp4": { kind: "video", maxBytes: 16 * MB },
};

/** The size limit of an upload request: the largest file, and room for the other parts of the form. */
export const UPLOAD_MAX_BODY = 101 * MB;

const HREF = "/documentation/business-messaging/whatsapp/support/error-codes";

/** Errors that arrive in a `failed` status webhook. */
export const STATUS_ERRORS: Record<StatusReason, { code: number; title: string; details: string }> = {
  outsideWindow: { code: 131047, title: "Re-engagement message", details: "More than 24 hours have passed since the recipient last replied to the sender number." },
  undeliverable: { code: 131026, title: "Message Undeliverable", details: "Unable to deliver message. Reasons can include: The recipient phone number is not a WhatsApp phone number." },
};

/** Errors that the send request gets as its answer. */
export const REQUEST_ERRORS = {
  rateLimit: { status: 400, code: 130429, message: "(#130429) Rate limit hit", details: "Cloud API message throughput has been reached." },
  server: { status: 500, code: 131000, message: "(#131000) Something went wrong", details: "Message failed to send due to an unknown error." },
};

/** The answer to a message with a media id that does not exist or is too old. */
export const BAD_MEDIA_ID = { status: 400, code: 131009, message: "(#131009) Parameter value is not valid" };

export const UNSUPPORTED = { code: 131051, title: "Message type unknown", details: "Message type is currently not supported." };

export function statusError(kind: StatusReason) {
  const e = STATUS_ERRORS[kind];
  return { code: e.code, title: e.title, message: e.title, error_data: { details: e.details }, href: HREF };
}

export const CATEGORIES: readonly Category[] = ["marketing", "utility", "authentication", "service"];

/** True when `value` is one of the CATEGORIES. */
export function isCategory(value: unknown): value is Category {
  return (CATEGORIES as readonly unknown[]).includes(value);
}
