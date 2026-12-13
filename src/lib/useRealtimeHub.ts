import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientPlatform } from '../types';

export interface RealtimeEvent {
  type: string;
  payload: unknown;
  timestamp: string;
}

export type WsStatus = 'connected' | 'connecting' | 'disconnected';

export function useRealtimeHub(
  token: string | null,
  platform: ClientPlatform,
  onEvent: (event: RealtimeEvent) => void
) {
  const [wsStatus, setWsStatus] = useState<WsStatus>('disconnected');
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const wsRef = useRef<WebSocket | null>(null);

  const sendRealtimeMessage = useCallback((message: unknown): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  }, []);

  useEffect(() => {
    if (!token) {
      setWsStatus('disconnected');
      return;
    }

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;

    function connect() {
      if (cancelled) return;
      setWsStatus('connecting');
      const base = document.querySelector('base')?.href || window.location.href;
      const serverUrl = new URL('/ws', base);
      serverUrl.protocol = serverUrl.protocol === 'https:' ? 'wss:' : 'ws:';
      serverUrl.searchParams.set('token', token!);
      serverUrl.searchParams.set('platform', platform);
      const url = serverUrl.toString();
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        attempt = 0;
        setWsStatus('connected');
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25000);
      };

      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data) as RealtimeEvent;
          if (parsed && parsed.type && parsed.type !== 'pong') {
            onEventRef.current(parsed);
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        if (pingTimer) clearInterval(pingTimer);
        if (cancelled) return;
        setWsStatus('disconnected');
        const delay = Math.min(8000, 1000 * Math.pow(1.5, attempt));
        attempt += 1;
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();

    return () => {
      cancelled = true;
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [token, platform]);

  return { wsStatus, sendRealtimeMessage };
}
