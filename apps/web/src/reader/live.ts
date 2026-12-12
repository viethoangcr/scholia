import { useEffect, useRef, useState } from "react";
import { wsUrl } from "../api";

export interface LiveEvent {
  type:
    | "artifact_updated"
    | "comment_created"
    | "comment_replied"
    | "comment_resolved"
    | "comment_reopened"
    | "session_joined"
    | "session_left"
    | "session_agent_merged"
    | "presence"
    | "edit_mode_changed";
  payload: Record<string, unknown>;
}

const PING_MS = 30_000;

/**
 * Lightweight hibernatable push listener: JSON events only, "ping" keepalives answered by the DO's
 * auto-response (no wakeup), reconnect with backoff.
 */
export function useLiveEvents(path: string | null, onEvent: (event: LiveEvent) => void): { connected: boolean } {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!path) return;
    let socket: WebSocket | null = null;
    let ping: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let closed = false;

    const connect = () => {
      socket = new WebSocket(wsUrl(path));
      socket.addEventListener("open", () => {
        attempts = 0;
        setConnected(true);
        ping = setInterval(() => socket?.send("ping"), PING_MS);
      });
      socket.addEventListener("message", (event) => {
        if (typeof event.data !== "string" || event.data === "pong") return;
        try {
          handler.current(JSON.parse(event.data) as LiveEvent);
        } catch {
          // Ignore malformed frames.
        }
      });
      socket.addEventListener("close", () => {
        setConnected(false);
        clearInterval(ping);
        if (!closed) retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempts++));
      });
    };
    connect();
    return () => {
      closed = true;
      clearInterval(ping);
      clearTimeout(retry);
      socket?.close();
    };
  }, [path]);

  return { connected };
}
