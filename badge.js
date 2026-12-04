import { store } from "./store.js";

let setupIsComplete = false;

function isStandaloneApp() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    navigator.standalone === true
  );
}

function getPermissionButton() {
  return document.querySelector("#enableBadgeButton");
}

function refreshPermissionButton() {
  const button = getPermissionButton();
  if (!button) {
    return;
  }

  const notificationIsAvailable = typeof globalThis.Notification !== "undefined";
  const badgeIsAvailable = "setAppBadge" in navigator;
  const shouldShow =
    isStandaloneApp() &&
    notificationIsAvailable &&
    badgeIsAvailable &&
    globalThis.Notification.permission === "default";

  button.hidden = !shouldShow;
}

// 期限が来ている復習カード数を、ホーム画面アイコンへ反映します。
export async function updateBadge() {
  if (!("setAppBadge" in navigator)) {
    return;
  }

  try {
    const dueCount = await store.countDueCards();
    if (dueCount > 0) {
      await navigator.setAppBadge(dueCount);
    } else if ("clearAppBadge" in navigator) {
      await navigator.clearAppBadge();
    } else {
      await navigator.setAppBadge(0);
    }
  } catch {
    // バッジが使えない状況でも、学習画面には影響させません。
  }
}

// 起動時、画面へ戻ったとき、許可ボタンの操作をまとめて準備します。
export function setupBadge() {
  if (setupIsComplete) {
    return;
  }
  setupIsComplete = true;

  const button = getPermissionButton();
  if (button) {
    button.addEventListener("click", async () => {
      if (typeof globalThis.Notification === "undefined") {
        button.hidden = true;
        return;
      }

      try {
        const permission = await globalThis.Notification.requestPermission();
        button.hidden = permission !== "default";
        if (permission === "granted") {
          await updateBadge();
        }
      } catch {
        button.hidden = true;
      }
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      refreshPermissionButton();
      void updateBadge();
    }
  });

  refreshPermissionButton();
  void updateBadge();
}
