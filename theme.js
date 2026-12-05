const MORNING_START_HOUR = 5;
const AFTERNOON_START_HOUR = 12;
const NIGHT_START_HOUR = 18;

let setupIsComplete = false;
let nextChangeTimer;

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
