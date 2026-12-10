let registrationPromise;
let reloadIsStarting = false;

export function parseAppVersion(sourceText) {
  const match = String(sourceText ?? "").match(
    /APP_VERSION\s*=\s*["']([^"']+)["']/,
  );
  return match?.[1] ?? null;
}

export async function registerAppServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    return null;
  }
  if (!registrationPromise) {
    registrationPromise = navigator.serviceWorker.register(
      "./service-worker.js",
      { updateViaCache: "none" },
    );
  }
  return registrationPromise;
}

export async function getPublishedAppVersion() {
  const versionUrl = new URL("./version.js", window.location.href);
  versionUrl.searchParams.set("check", String(Date.now()));
  const response = await fetch(versionUrl, { cache: "no-store" });
  if (!response.ok) {
    throw new Error("公開中のバージョンを確認できませんでした。");
  }
  const version = parseAppVersion(await response.text());
  if (!version) {
    throw new Error("公開中のバージョン番号を読み取れませんでした。");
  }
  return version;
}

export async function getAppUpdateState() {
  const currentVersion = String(globalThis.APP_VERSION ?? "");
  if (!currentVersion) {
    throw new Error("現在のバージョン番号を確認できませんでした。");
  }
  const publishedVersion = await getPublishedAppVersion();
  return {
    currentVersion,
    publishedVersion,
    updateAvailable: publishedVersion !== currentVersion,
  };
}

function waitForControllerChange(previousController, timeoutMilliseconds = 15000) {
  return new Promise((resolve, reject) => {
    if (navigator.serviceWorker.controller !== previousController) {
      resolve();
      return;
    }
    let timeoutId;
    const finish = () => {
      clearTimeout(timeoutId);
      navigator.serviceWorker.removeEventListener("controllerchange", finish);
      resolve();
    };
    navigator.serviceWorker.addEventListener("controllerchange", finish);
    if (navigator.serviceWorker.controller !== previousController) {
      finish();
      return;
    }
    timeoutId = setTimeout(() => {
      navigator.serviceWorker.removeEventListener("controllerchange", finish);
      reject(new Error("更新の切り替えに時間がかかっています。もう一度お試しください。"));
    }, timeoutMilliseconds);
  });
}

export async function applyAppUpdate(onUpdateFound) {
  if (!("serviceWorker" in navigator)) {
    throw new Error("このブラウザではアプリの自動更新を利用できません。");
  }

  const updateState = await getAppUpdateState();
  if (!updateState.updateAvailable) {
    return { ...updateState, status: "current" };
  }

  onUpdateFound?.(updateState);
  const registration = await registerAppServiceWorker();
  if (!registration) {
    throw new Error("更新機能を開始できませんでした。");
  }

  const previousController = navigator.serviceWorker.controller;
  await registration.update();

  if (!previousController) {
    await navigator.serviceWorker.ready;
  } else if (registration.installing || registration.waiting) {
    await waitForControllerChange(previousController);
  }

  if (!reloadIsStarting) {
    reloadIsStarting = true;
    window.location.reload();
  }
  return { ...updateState, status: "reloading" };
}
