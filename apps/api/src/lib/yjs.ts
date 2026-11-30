import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

/** y-websocket wire format: first varUint is the message type. */
export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const TEXT_NAME = "markdown";

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0));
}

/** Encodes an anchor as a pair of Y.RelativePositions that follow the text while humans type. */
export function relativeAnchor(text: Y.Text, start: number, end: number): { start: string; end: string } {
  return {
    start: toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, start, 0))),
    end: toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, end, -1))),
  };
}

export function absoluteAnchor(doc: Y.Doc, start: string, end: string): { start: number; end: number } | null {
  const a = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromBase64(start)), doc);
  const b = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromBase64(end)), doc);
  if (!a || !b || b.index <= a.index) return null;
  return { start: a.index, end: b.index };
}

export function syncStep1Message(doc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(encoder, doc);
  return encoding.toUint8Array(encoder);
}

export function updateMessage(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

/**
 * Handles one binary frame from an editor. Returns the reply to send back (if any) and whether the
 * frame is an awareness update that should be relayed verbatim to the other editors.
 */
export function handleMessage(
  doc: Y.Doc,
  data: Uint8Array,
  origin: unknown,
): { reply: Uint8Array | null; relay: boolean } {
  const decoder = decoding.createDecoder(data);
  const type = decoding.readVarUint(decoder);
  if (type === MESSAGE_AWARENESS) return { reply: null, relay: true };
  if (type !== MESSAGE_SYNC) return { reply: null, relay: false };
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.readSyncMessage(decoder, encoder, doc, origin);
  return { reply: encoding.length(encoder) > 1 ? encoding.toUint8Array(encoder) : null, relay: false };
}

/**
 * Applies a UTF-16 splice to Y.Text. Y.Text indices count UTF-16 code units, matching JS strings.
 */
export function spliceText(text: Y.Text, start: number, end: number, insert: string): void {
  if (end > start) text.delete(start, end - start);
  if (insert) text.insert(start, insert);
}
