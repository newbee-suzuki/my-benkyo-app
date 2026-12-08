const MORNING_START_HOUR = 6;
const AFTERNOON_START_HOUR = 14;
const NIGHT_START_HOUR = 18;

let setupIsComplete = false;
let nextChangeTimer;
let customBackgroundUrl;

// 端末に設定されている現地時刻で、表示する背景を決めます。
export function getTimeTheme(date = new Date()) {
  const hour = date.getHours();

  if (hour >= MORNING_START_HOUR && hour < AFTERNOON_START_HOUR) {
    return "morning";
  }
  if (hour >= AFTERNOON_START_HOUR && hour < NIGHT_START_HOUR) {
    return "afternoon";
  }
  return "night";
}

export function updateTimeBackground(date = new Date()) {
  const theme = getTimeTheme(date);
  document.documentElement.dataset.timeTheme = theme;
  return theme;
}

export function applyCustomWallpaper(imageBlob) {
  if (!(imageBlob instanceof Blob)) {
    throw new Error("壁紙の画像を表示できませんでした。");
  }
  if (customBackgroundUrl) {
    URL.revokeObjectURL(customBackgroundUrl);
  }
  customBackgroundUrl = URL.createObjectURL(imageBlob);
  document.documentElement.style.setProperty(
    "--custom-background-image",
    `url("${customBackgroundUrl}")`,
  );
  document.documentElement.dataset.wallpaperMode = "custom";
  return customBackgroundUrl;
}

export function useTimeWallpaper() {
  if (customBackgroundUrl) {
    URL.revokeObjectURL(customBackgroundUrl);
    customBackgroundUrl = undefined;
  }
  document.documentElement.style.removeProperty("--custom-background-image");
  delete document.documentElement.dataset.wallpaperMode;
  return updateTimeBackground();
}

function getNextChangeTime(now) {
  const nextChange = new Date(now);
  nextChange.setMinutes(0, 0, 0);

  if (now.getHours() < MORNING_START_HOUR) {
    nextChange.setHours(MORNING_START_HOUR);
  } else if (now.getHours() < AFTERNOON_START_HOUR) {
    nextChange.setHours(AFTERNOON_START_HOUR);
  } else if (now.getHours() < NIGHT_START_HOUR) {
    nextChange.setHours(NIGHT_START_HOUR);
  } else {
    nextChange.setDate(nextChange.getDate() + 1);
    nextChange.setHours(MORNING_START_HOUR);
  }

  return nextChange;
}

function scheduleNextChange() {
  clearTimeout(nextChangeTimer);
  const now = new Date();
  const delay = Math.max(1000, getNextChangeTime(now).getTime() - now.getTime());

  nextChangeTimer = setTimeout(() => {
    updateTimeBackground();
    scheduleNextChange();
  }, delay);
}

export function setupTimeBackground() {
  if (setupIsComplete) return;
  setupIsComplete = true;

  updateTimeBackground();
  scheduleNextChange();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      updateTimeBackground();
      scheduleNextChange();
    }
  });
}
