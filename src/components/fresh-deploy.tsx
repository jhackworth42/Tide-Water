"use client";

import { useEffect } from "react";

/** Ask any service worker to check for a new version as soon as the page loads. */
export function FreshDeploy() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    const reload = () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", reload);
    void navigator.serviceWorker.getRegistrations().then((registrations) => {
      for (const registration of registrations) {
        void registration.update();
        registration.waiting?.postMessage({ type: "SKIP_WAITING" });
      }
    });
    return () => navigator.serviceWorker.removeEventListener("controllerchange", reload);
  }, []);
  return null;
}
