"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { IconBell, IconBellOff, IconBrandWhatsapp } from "@tabler/icons-react";
import { api, ApiError } from "@/lib/api";
import { getCurrentUserRole, getCurrentUserSession } from "@/lib/auth";
type Update = {
  id: string;
  phone: string;
  type: string;
  contactName: string | null;
  createdAt: string;
};
type Feed = {
  enabled: boolean;
  cursor: string;
  pendingChats: number;
  messages: Update[];
  hasMore: boolean;
};
const INTERVAL = 20000;
export default function OfficeWhatsappBrowserNotifications() {
  const role = useMemo(() => getCurrentUserRole(), []),
    user = useMemo(() => getCurrentUserSession()?.sub ?? "office", []),
    allowed = role === "ADMIN" || role === "OFFICE";
  const cursorKey = `rev:whatsapp-updates:cursor:v1:${user}`,
    enabledKey = `rev:whatsapp-updates:enabled:v1:${user}`;
  const [pending, setPending] = useState(0),
    [enabled, setEnabled] = useState(false),
    [permission, setPermission] = useState<
      NotificationPermission | "unsupported"
    >("unsupported"),
    [error, setError] = useState("");
  const polling = useRef(false),
    alive = useRef(false),
    notifyEnabled = useRef(false);
  useEffect(() => {
    alive.current = true;
    if (allowed && typeof Notification !== "undefined") {
      setPermission(Notification.permission);
      setEnabled(
        Notification.permission === "granted" &&
          localStorage.getItem(enabledKey) !== "0",
      );
    }
    const changed = (event: StorageEvent) => {
      if (event.key === enabledKey && typeof Notification !== "undefined")
        setEnabled(
          Notification.permission === "granted" && event.newValue !== "0",
        );
    };
    window.addEventListener("storage", changed);
    return () => {
      alive.current = false;
      window.removeEventListener("storage", changed);
    };
  }, [allowed, enabledKey]);
  useEffect(() => {
    notifyEnabled.current = enabled;
  }, [enabled]);
  const poll = useCallback(async () => {
    if (!allowed || polling.current) return;
    polling.current = true;
    try {
      const perform = async () => {
        for (let batch = 0; batch < 5; batch++) {
          const before = localStorage.getItem(cursorKey);
          const feed = await api<Feed>(
            `/whatsapp-customers/updates${before ? `?after=${encodeURIComponent(before)}` : ""}`,
            { redirectOnAuthError: false, cache: "no-store" },
          );
          if (!alive.current) return;
          setPending(feed.pendingChats);
          // Another tab may have already advanced the same user's notification cursor.
          if (localStorage.getItem(cursorKey) !== before) return;
          localStorage.setItem(cursorKey, feed.cursor);
          if (
            before &&
            feed.enabled &&
            notifyEnabled.current &&
            localStorage.getItem(enabledKey) !== "0" &&
            typeof Notification !== "undefined" &&
            Notification.permission === "granted"
          ) {
            const grouped = new Map<
              string,
              { latest: Update; count: number }
            >();
            for (const message of feed.messages) {
              const entry = grouped.get(message.phone);
              grouped.set(message.phone, {
                latest: message,
                count: (entry?.count ?? 0) + 1,
              });
            }
            for (const { latest, count } of grouped.values()) {
              const href = `/customers/whatsapp?chat=${latest.phone}`;
              const options: NotificationOptions = {
                body: `${latest.contactName || "+" + latest.phone}${count > 1 ? ` · ${count} mensajes nuevos` : " te escribió por WhatsApp"}.`,
                icon: "/pwa-icon-v2-192.png",
                tag: `whatsapp-chat-${latest.phone}`,
                data: { kind: "whatsapp-chat", phone: latest.phone },
              };
              try {
                const registration =
                  await navigator.serviceWorker?.getRegistration();
                if (registration)
                  await registration.showNotification(
                    "Nuevo mensaje de WhatsApp",
                    options,
                  );
                else {
                  const notification = new Notification(
                    "Nuevo mensaje de WhatsApp",
                    options,
                  );
                  notification.onclick = () => {
                    window.open(href, "rev-whatsapp-chats")?.focus();
                    notification.close();
                  };
                }
              } catch {
                if (alive.current)
                  setError(
                    "No se pudo mostrar el aviso del navegador. Los mensajes siguen en la bandeja.",
                  );
              }
            }
          }
          if (!feed.hasMore) break;
        }
      };
      if (navigator.locks?.request)
        await navigator.locks.request(
          cursorKey,
          { ifAvailable: true },
          async (lock) => {
            if (lock) await perform();
          },
        );
      else await perform();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409)
        localStorage.removeItem(cursorKey);
    } finally {
      polling.current = false;
    }
  }, [allowed, cursorKey, enabledKey]);
  useEffect(() => {
    if (!allowed) return;
    void poll();
    const timer = setInterval(() => void poll(), INTERVAL);
    const visible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [allowed, poll]);
  async function toggle() {
    setError("");
    if (enabled) {
      localStorage.setItem(enabledKey, "0");
      setEnabled(false);
      return;
    }
    if (typeof Notification === "undefined") return;
    const next = await Notification.requestPermission();
    if (!alive.current) return;
    setPermission(next);
    if (next === "granted") {
      localStorage.setItem(enabledKey, "1");
      setEnabled(true);
    } else
      setError(
        "El navegador no autorizó los avisos. Puedes revisar los mensajes desde WhatsApp.",
      );
  }
  if (!allowed) return null;
  return (
    <Stack gap={4}>
      <Button
        component="a"
        href="/customers/whatsapp"
        size="xs"
        variant="subtle"
        fullWidth
        leftSection={<IconBrandWhatsapp size={15} />}
        styles={{ inner: { justifyContent: "flex-start" } }}
      >
        WhatsApp · {pending} {pending === 1 ? "pendiente" : "pendientes"}
      </Button>
      {permission !== "unsupported" && (
        <Button
          size="xs"
          variant="light"
          color={enabled ? "green" : permission === "denied" ? "red" : "blue"}
          onClick={() => void toggle()}
          disabled={permission === "denied"}
          leftSection={
            enabled ? <IconBell size={15} /> : <IconBellOff size={15} />
          }
          fullWidth
          styles={{ inner: { justifyContent: "flex-start" } }}
        >
          {enabled
            ? "Avisos de WhatsApp activos"
            : permission === "denied"
              ? "Avisos de WhatsApp bloqueados"
              : "Activar avisos de WhatsApp"}
        </Button>
      )}
      {enabled && (
        <Text size="xs" c="dimmed">
          Avisos mientras REV está abierto.
        </Text>
      )}
      {error && (
        <Text size="xs" c="red" role="alert">
          {error}
        </Text>
      )}
    </Stack>
  );
}
