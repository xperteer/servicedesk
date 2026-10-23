"use client";

import { apiFetch } from "./api";

/**
 * Web Push im Browser: Service Worker (public/sw.js, nur für Push) registrieren, Erlaubnis einholen, Abonnement beim
 * Server hinterlegen. Die Kennung des Geräts merkt sich der Browser, um es wieder abzumelden (auch beim Abmelden).
 */

const DEVICE_KEY = "sd-push-device";

export type PushSupport = "supported" | "unsupported" | "ios-install" | "denied";

function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** Kann dieser Browser Web Push? Auf dem iPhone nur als App auf dem Home-Bildschirm (ab iOS 16.4). */
export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  if (isIos() && !isStandalone()) return "ios-install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  return "supported";
}

function storedDevice(): string | null {
  try {
    return localStorage.getItem(DEVICE_KEY);
  } catch {
    return null;
  }
}

function storeDevice(id: string | null): void {
  try {
    if (id) localStorage.setItem(DEVICE_KEY, id);
    else localStorage.removeItem(DEVICE_KEY);
  } catch {
    // Privater Modus o. Ä.: Das Gerät lässt sich dann nur über die Geräteliste entfernen.
  }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  return navigator.serviceWorker.ready;
}

/** Kennung dieses Geräts beim Server, falls es für Push registriert ist und der Browser das Abonnement noch hat. */
export async function currentPushDevice(): Promise<string | null> {
  const id = storedDevice();
  if (!id || pushSupport() !== "supported") return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  const subscription = await reg?.pushManager.getSubscription();
  return subscription ? id : null;
}

/** Push auf diesem Gerät einschalten. Liefert die Kennung des Geräts beim Server. */
export async function enablePush(publicKey: string): Promise<string> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Der Browser hat Benachrichtigungen nicht erlaubt. Bitte in den Einstellungen der Website zulassen.");
  const reg = await registration();
  const existing = await reg.pushManager.getSubscription();
  const subscription = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  const saved = await apiFetch<{ id: string }>("/api/v1/me/push-subscriptions", { method: "POST", body: subscription.toJSON() });
  storeDevice(saved.id);
  return saved.id;
}

/** Push auf diesem Gerät ausschalten: beim Browser abmelden und beim Server entfernen. */
export async function disablePush(): Promise<void> {
  const id = storedDevice();
  storeDevice(null);
  const reg = typeof navigator !== "undefined" && "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration("/") : undefined;
  await (await reg?.pushManager.getSubscription())?.unsubscribe().catch(() => undefined);
  if (id) await apiFetch(`/api/v1/me/push-subscriptions/${id}`, { method: "DELETE" }).catch(() => undefined);
}
