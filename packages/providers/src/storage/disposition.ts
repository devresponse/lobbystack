/**
 * The header that saves a download under `fileName` instead of opening it.
 * `filename*` carries the letters outside ASCII (RFC 6266); the plain name is
 * for a client that can't read it.
 */
export function attachmentDisposition(fileName: string): string {
  const plain = fileName.replace(/[^\x20-\x7E]|["\\%]/gu, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
