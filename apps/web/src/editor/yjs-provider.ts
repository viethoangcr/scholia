import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
/** Local edits are merged with Y.mergeUpdates and sent at most every 75 ms (spec §5.2). */
export const BATCH_MS = 75;

/**
 * Minimal y-websocket-compatible provider for the ArtifactCoordinator edit socket. JSON text frames
 * (agent merges, session end) are forwarded to `onEvent`.
 */
export class ScholiaYjsProvider {
  readonly awareness: awarenessProtocol.Awareness;
  private socket: WebSocket;
  private pending: Uint8Array[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  synced = false;

  constructor(
    url: string,
    readonly doc: Y.Doc,
    private readonly handlers: {
      onEvent?: (event: { type: string; payload: Record<string, unknown> }) => void;
      onStatus?: (status: "connecting" | "synced" | "closed", reason?: string) => void;
    } = {},
  ) {
    this.awareness = new awarenessProtocol.Awareness(doc);
    this.socket = new WebSocket(url);
    this.socket.binaryType = "arraybuffer";
    handlers.onStatus?.("connecting");
    this.socket.addEventListener("open", () => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeSyncStep1(encoder, doc);
      this.socket.send(encoding.toUint8Array(encoder));
      this.sendAwareness([doc.clientID]);
    });
    this.socket.addEventListener("message", (event) => this.receive(event.data));
    this.socket.addEventListener("close", (event) => handlers.onStatus?.("closed", event.reason));
    doc.on("update", this.onDocUpdate);
    this.awareness.on("update", this.onAwarenessUpdate);
  }

  private receive(data: unknown) {
    if (typeof data === "string") {
      if (data === "pong") return;
      try {
        this.handlers.onEvent?.(JSON.parse(data));
      } catch {
        // Ignore malformed frames.
      }
      return;
    }
    const decoder = decoding.createDecoder(new Uint8Array(data as ArrayBuffer));
    const type = decoding.readVarUint(decoder);
    if (type === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      const kind = syncProtocol.readSyncMessage(decoder, encoder, this.doc, this);
      if (encoding.length(encoder) > 1) this.socket.send(encoding.toUint8Array(encoder));
      if (!this.synced && kind !== syncProtocol.messageYjsSyncStep1) {
        this.synced = true;
        this.handlers.onStatus?.("synced");
      }
    } else if (type === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), this);
    }
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this) return;
    this.pending.push(update);
    this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
  };

  private onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === this) return;
    this.sendAwareness([...added, ...updated, ...removed]);
  };

  private sendAwareness(clients: number[]) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.awareness, clients));
    this.socket.send(encoding.toUint8Array(encoder));
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.pending.length === 0 || this.socket.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, Y.mergeUpdates(this.pending));
    this.pending = [];
    this.socket.send(encoding.toUint8Array(encoder));
  }

  destroy() {
    this.flush();
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], "local");
    this.doc.off("update", this.onDocUpdate);
    this.awareness.off("update", this.onAwarenessUpdate);
    this.socket.close();
  }
}
