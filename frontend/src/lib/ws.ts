import { WS_BASE } from "./api";
import type { SeatDeltaResponse, SeatMapSnapshot, SeatState } from "./types";

export type WsStatus = "connecting" | "live" | "reconnecting";

export interface SeatChangedMessage {
  type: "seat.changed";
  seq: number;
  event_id: number;
  seat_ids: number[];
  seat_labels: string[];
  state: SeatState;
  server_time: string;
}

export interface ConnectionReadyMessage {
  type: "connection.ready";
  event_id: number;
  seq: number;
}

export type SeatSyncMessage = ({ type: "seat.sync" } & (SeatMapSnapshot | SeatDeltaResponse));

export interface SeatWsCallbacks {
  getLastSeq: () => number;
  onStatus: (status: WsStatus) => void;
  onSeatChanged: (msg: SeatChangedMessage) => void;
  onSync: (msg: SeatSyncMessage) => void;
  onNeedSync: (sinceSeq: number) => void;
}

/**
 * WebSocket manager with exponential backoff reconnect and sequence-gap catch-up (D6).
 */
export function connectSeatWebSocket(eventId: number, cb: SeatWsCallbacks): () => void {
  let ws: WebSocket | null = null;
  let closedByCaller = false;
  let retryAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleReconnect = () => {
    if (closedByCaller) return;
    cb.onStatus("reconnecting");
    const delay = Math.min(8000, 400 * 2 ** Math.min(retryAttempt, 5));
    retryAttempt += 1;
    reconnectTimer = setTimeout(open, delay);
  };

  const open = () => {
    if (closedByCaller) return;
    cb.onStatus(retryAttempt === 0 ? "connecting" : "reconnecting");
    const url = `${WS_BASE}/ws/events/${eventId}/seats/`;
    try {
      ws = new WebSocket(url);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      retryAttempt = 0;
      cb.onStatus("live");
      const lastSeq = cb.getLastSeq();
      if (lastSeq > 0) {
        ws?.send(JSON.stringify({ type: "sync", since_seq: lastSeq }));
      }
    };

    ws.onmessage = (evt) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(evt.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (data.type === "connection.ready") {
        const serverSeq = Number(data.seq ?? 0);
        const lastSeq = cb.getLastSeq();
        if (serverSeq > lastSeq) {
          ws?.send(JSON.stringify({ type: "sync", since_seq: lastSeq }));
        }
      } else if (data.type === "seat.changed") {
        const msg = data as unknown as SeatChangedMessage;
        const lastSeq = cb.getLastSeq();
        if (msg.seq > lastSeq + 1) {
          // Missed one or more messages — ask for delta or full snapshot
          cb.onNeedSync(lastSeq);
          ws?.send(JSON.stringify({ type: "sync", since_seq: lastSeq }));
        } else {
          cb.onSeatChanged(msg);
        }
      } else if (data.type === "seat.sync") {
        cb.onSync(data as unknown as SeatSyncMessage);
      }
    };

    ws.onclose = () => {
      if (!closedByCaller) scheduleReconnect();
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  open();

  return () => {
    closedByCaller = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
