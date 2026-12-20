import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "./api";

export function useUnreadNotifications(userId?: string) {
  const [status, setStatus] = useState<{ userId: string; unread: boolean }>();
  const pending = useRef<AbortController>();

  const refreshUnread = useCallback(() => {
    if (!userId) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    apiFetch<{ unread: boolean }>("/notifications/unread", { signal: request.signal })
      .then(({ unread }) => {
        if (!request.signal.aborted) setStatus({ userId, unread });
      })
      .catch(() => {});
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    function refreshWhenVisible() {
      if (document.visibilityState === "visible") refreshUnread();
    }

    refreshUnread();
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const timer = window.setInterval(refreshWhenVisible, 60_000);
    return () => {
      pending.current?.abort();
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.clearInterval(timer);
    };
  }, [refreshUnread, userId]);

  return { hasUnread: status?.userId === userId && !!status?.unread, refreshUnread };
}
