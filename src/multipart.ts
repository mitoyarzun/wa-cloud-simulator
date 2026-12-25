// A small reader for the body of a multipart/form-data request (RFC 7578). The package has no dependency.
// The reader of Node (`Response.formData`) refuses a field name with no quotes, which some HTTP clients send.

export interface Part {
  name: string;
  /** True when the part has a file name: a client gives one to a file, and not to a text field. */
  isFile: boolean;
  /** The content type of the part in lower case with no parameters, or an empty string. */
  mime: string;
  bytes: Buffer;
}

/** The parts of `body`, or null when the content type or the body is not a correct multipart form. */
export function parseMultipart(contentType: string | undefined, body: Buffer): Part[] | null {
  const found = /^multipart\/form-data\s*;(?:.*;)?\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType ?? "");
  if (!found) return null;
  const mark = `--${found[1] ?? found[2]}`;
  const parts: Part[] = [];
  // The first mark starts the body, or follows a text that has no meaning.
  let at = body.subarray(0, mark.length).equals(Buffer.from(mark)) ? 0 : body.indexOf(`\r\n${mark}`) + 2;
  if (at === 1) return null;
  for (;;) {
    at += Buffer.byteLength(mark);
    if (body.subarray(at, at + 2).toString("latin1") === "--") return parts;
    const headStart = body.indexOf("\r\n", at);
    const headEnd = headStart < 0 ? -1 : body.indexOf("\r\n\r\n", headStart);
    const end = headEnd < 0 ? -1 : body.indexOf(`\r\n${mark}`, headEnd + 4);
    if (end < 0) return null;
    const head = body.subarray(headStart, headEnd).toString("utf8");
    const disposition = /^content-disposition:(.*)$/im.exec(head)?.[1] ?? "";
    const name = /;\s*name=(?:"([^"]*)"|([^;\s]+))/i.exec(disposition);
    if (!name) return null;
    parts.push({
      name: name[1] ?? name[2],
      isFile: /;\s*filename\*?=/i.test(disposition),
      mime: (/^content-type:\s*([^;\r\n]*)/im.exec(head)?.[1] ?? "").trim().toLowerCase(),
      bytes: body.subarray(headEnd + 4, end),
    });
    at = end + 2;
  }
}
