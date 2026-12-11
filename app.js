import { store } from "./store.js";
import { setupBadge, updateBadge } from "./badge.js";
import { APP_CONFIG } from "./config.js";
import { configureSound, playUiSound } from "./sound.js";
import {
  applyCustomWallpaper,
  setupTimeBackground,
  useTimeWallpaper,
} from "./theme.js";
import {
  LANGUAGE_DEFINITIONS,
  detectCardLanguage,
  getLanguageLabel,
} from "./language.js";
import {
  applyAppUpdate,
  getAppUpdateState,
  registerAppServiceWorker,
} from "./updater.js";

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const MAX_CARDS_PER_SET = 10;
const MAX_NEW_CARDS_PER_SET = 3;
const MAX_WALLPAPER_SOURCE_SIZE = 40 * 1024 * 1024;
const MAX_WALLPAPER_DIMENSION = 2048;
const MAX_WALLPAPER_SAVED_SIZE = 4 * 1024 * 1024;
const VALID_RATINGS = new Set([1, 3, 4, 5]);
const TAB_ORDER = ["study", "review", "manage"];
const SOUND_KIND_BY_RATING = Object.freeze({
  1: "again",
  3: "hard",
  4: "normal",
  5: "easy",
});
const RATING_LABELS = Object.freeze({
  1: "もう一度",
  3: "難しい",
  4: "普通",
  5: "簡単",
});
const DATA_ACTIONS = Object.freeze({
  resetLearning: {
    title: "学習状況をリセットしますか？",
    description:
      "カードの文章は残ります。復習履歴・復習期限・学習回数・覚えやすさが初期状態に戻ります。",
    phrase: "リセット",
    buttonLabel: "学習状況をリセット",
  },
  deleteAllCards: {
    title: "すべての単語を削除しますか？",
    description:
      "すべてのカードと復習履歴を削除します。この端末では元に戻せません。",
    phrase: "すべて削除",
    buttonLabel: "すべて削除する",
  },
});

// 「もう一度」を押したカードを、次のセットまで覚えておく一時リストです。
// ページを閉じると消えてよい情報なので、localStorageには保存しません。
const retryCards = new Map();

export function fitImageDimensions(
  width,
  height,
  maxDimension = MAX_WALLPAPER_DIMENSION,
) {
  const safeWidth = Number(width);
  const safeHeight = Number(height);
  const safeMaximum = Number(maxDimension);
  if (
    !Number.isFinite(safeWidth) ||
    !Number.isFinite(safeHeight) ||
    !Number.isFinite(safeMaximum) ||
    safeWidth <= 0 ||
    safeHeight <= 0 ||
    safeMaximum <= 0
  ) {
    throw new Error("写真の大きさを確認できませんでした。");
  }

  const scale = Math.min(1, safeMaximum / Math.max(safeWidth, safeHeight));
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

function loadWallpaperImage(file) {
  return new Promise((resolve, reject) => {
    const imageUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({ image, imageUrl });
    image.onerror = () => {
      URL.revokeObjectURL(imageUrl);
      reject(new Error("選んだ写真を読み込めませんでした。"));
    };
    image.src = imageUrl;
  });
}

function canvasToJpegBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("写真を壁紙用に変換できませんでした。"));
        }
      },
      "image/jpeg",
      quality,
    );
  });
}

async function prepareWallpaperImage(file) {
  const looksLikeImage =
    file?.type?.startsWith("image/") ||
    /\.(avif|heic|heif|jpe?g|png|webp)$/i.test(file?.name ?? "");
  if (!looksLikeImage) {
    throw new Error("写真ファイルを選んでください。");
  }
  if (file.size > MAX_WALLPAPER_SOURCE_SIZE) {
    throw new Error("写真が大きすぎます。40MB以下の写真を選んでください。");
  }

  const { image, imageUrl } = await loadWallpaperImage(file);
  try {
    const size = fitImageDimensions(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("この端末では写真を壁紙用に変換できません。");
    }
    context.fillStyle = "#0b1020";
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(image, 0, 0, size.width, size.height);
    let wallpaperBlob;
    for (const quality of [0.82, 0.68, 0.52]) {
      wallpaperBlob = await canvasToJpegBlob(canvas, quality);
      if (wallpaperBlob.size <= MAX_WALLPAPER_SAVED_SIZE) {
        return wallpaperBlob;
      }
    }
    throw new Error("写真を十分に小さくできませんでした。別の写真を選んでください。");
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

/**
 * 評価をもとに、カードの次回学習日をSM-2で計算します。
 * 保存処理は行わず、受け取ったcardも直接変更しません。
 * 3つ目の引数は自動確認用です。通常は省略し、その時点の日時を使います。
 */
function applyReviewTime(date, reviewTimeSettings) {
  if (
    reviewTimeSettings?.enabled !== true ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(reviewTimeSettings.time ?? "")
  ) {
    return date;
  }

  const [hour, minute] = reviewTimeSettings.time.split(":").map(Number);
  date.setHours(hour, minute, 0, 0);
  return date;
}

export function scheduleNext(
  card,
  rating,
  now = new Date(),
  reviewTimeSettings = { enabled: false, time: "09:00" },
) {
  if (!card || typeof card !== "object") {
    throw new Error("復習日を計算できませんでした。カードの内容が正しくありません。");
  }
  if (!VALID_RATINGS.has(rating)) {
    throw new Error("復習日を計算できませんでした。評価は1、3、4、5のいずれかにしてください。");
  }

  const currentTime = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(currentTime.getTime())) {
    throw new Error("復習日を計算できませんでした。現在日時が正しくありません。");
  }

  const previousReps = Number(card.reps) || 0;
  const previousInterval = Number(card.interval) || 0;
  const previousEase = Number(card.ease) || 2.5;
  let nextReps;
  let nextInterval;

  if (rating < 3) {
    nextReps = 0;
    nextInterval = 1;
  } else {
    if (previousReps === 0) {
      nextInterval = 1;
    } else if (previousReps === 1) {
      nextInterval = 6;
    } else {
      // 仕様どおり、間隔の計算には更新前のeaseを使います。
      nextInterval = Math.round(previousInterval * previousEase);
    }
    nextReps = previousReps + 1;
  }

  const distanceFromEasy = 5 - rating;
  const calculatedEase =
    previousEase +
    (0.1 - distanceFromEasy * (0.08 + distanceFromEasy * 0.02));
  const nextEase = Math.max(1.3, calculatedEase);
  const nextDueDate = new Date(
    currentTime.getTime() + nextInterval * DAY_IN_MILLISECONDS,
  );
  const nextDue = applyReviewTime(nextDueDate, reviewTimeSettings).toISOString();

  return {
    ...card,
    reps: nextReps,
    interval: nextInterval,
    ease: nextEase,
    due: nextDue,
  };
}

// 横方向のスワイプだけを判定し、移動先のタブ名を返します。
export function getSwipeDestination(activeTab, deltaX, deltaY, blocked = false) {
  if (
    blocked ||
    !TAB_ORDER.includes(activeTab) ||
    Math.abs(deltaX) < 70 ||
    Math.abs(deltaX) < Math.abs(deltaY) * 1.35
  ) {
    return null;
  }

  const currentIndex = TAB_ORDER.indexOf(activeTab);
  const nextIndex = deltaX < 0 ? currentIndex + 1 : currentIndex - 1;
  return TAB_ORDER[nextIndex] ?? null;
}

// 言語欄の横スワイプだけを判定し、前後の言語を循環して返します。
export function getLanguageSwipeDestination(
  languages,
  currentCode,
  deltaX,
  deltaY,
) {
  const codes = (Array.isArray(languages) ? languages : [])
    .map((language) =>
      typeof language === "string" ? language : language?.code,
    )
    .filter(Boolean);
  if (
    codes.length < 2 ||
    Math.abs(deltaX) < 50 ||
    Math.abs(deltaX) < Math.abs(deltaY) * 1.35
  ) {
    return null;
  }

  const foundIndex = codes.indexOf(currentCode);
  const currentIndex = foundIndex >= 0 ? foundIndex : 0;
  const direction = deltaX < 0 ? 1 : -1;
  return codes[(currentIndex + direction + codes.length) % codes.length];
}

// 問題や答えが表示されていても移動できるよう、評価の保存中だけ止めます。
export function isStudySwipeBlocked(isSaving = false) {
  return Boolean(isSaving);
}

// 評価後に呼び出し、「もう一度」のカードだけを次セット用に残します。
export function updateRetryList(card, rating) {
  if (!card || typeof card.id !== "string") {
    throw new Error("再出題リストを更新できませんでした。カードのidが正しくありません。");
  }
  if (!VALID_RATINGS.has(rating)) {
    throw new Error("再出題リストを更新できませんでした。評価が正しくありません。");
  }

  if (rating === 1) {
    retryCards.set(card.id, { ...card });
  } else {
    retryCards.delete(card.id);
  }
}

// 管理画面で削除したカードが、次セットの一時リストに残らないようにします。
export function removeFromRetryList(cardId) {
  retryCards.delete(cardId);
}

export function clearRetryList() {
  retryCards.clear();
}

function addWithoutDuplicates(destination, registeredIds, cards, limit) {
  for (const card of cards) {
    if (destination.length >= limit) {
      break;
    }
    if (!registeredIds.has(card.id)) {
      destination.push({ ...card });
      registeredIds.add(card.id);
    }
  }
}

// セット開始時に出題カードを確定します。セット途中ではこの関数を呼びません。
export async function buildStudySet(language = null) {
  const selectedCards = [];
  const selectedIds = new Set();

  // 1. 前のセットで「もう一度」だったカードを最優先にします。
  const retries = [...retryCards.values()].filter(
    (card) => !language || detectCardLanguage(card.foreign) === language,
  );
  addWithoutDuplicates(
    selectedCards,
    selectedIds,
    retries,
    MAX_CARDS_PER_SET,
  );

  // 今回のセットに移したカードは一時リストから取り除きます。
  // このセットでもう一度 rating=1 になれば、評価時に再び追加されます。
  for (const card of selectedCards) {
    retryCards.delete(card.id);
  }

  // 2. 期限が来ている復習カードを追加します。
  if (selectedCards.length < MAX_CARDS_PER_SET) {
    const dueCards = await store.getDueCards(MAX_CARDS_PER_SET, language);
    addWithoutDuplicates(
      selectedCards,
      selectedIds,
      dueCards,
      MAX_CARDS_PER_SET,
    );
  }

  // 3. 残り枠に新規カードを最大3枚だけ追加します。
  const availableSlots = MAX_CARDS_PER_SET - selectedCards.length;
  const newCardLimit = Math.min(MAX_NEW_CARDS_PER_SET, availableSlots);
  if (newCardLimit > 0) {
    const newCards = await store.getNewCards(newCardLimit, language);
    addWithoutDuplicates(
      selectedCards,
      selectedIds,
      newCards,
      MAX_CARDS_PER_SET,
    );
  }

  return selectedCards;
}

// ダブルクォートで囲まれた値にも対応する、小さなCSV読み込み処理です。
export function parseCsv(csvText) {
  const rows = [];
  let row = [];
  let value = "";
  let insideQuotes = false;

  for (let index = 0; index < csvText.length; index += 1) {
    const character = csvText[index];
    const nextCharacter = csvText[index + 1];

    if (character === '"' && insideQuotes && nextCharacter === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      insideQuotes = !insideQuotes;
    } else if (character === "," && !insideQuotes) {
      row.push(value);
      value = "";
    } else if ((character === "\n" || character === "\r") && !insideQuotes) {
      if (character === "\r" && nextCharacter === "\n") {
        index += 1;
      }
      row.push(value);
      if (row.some((cell) => cell.trim() !== "")) {
        rows.push(row);
      }
      row = [];
      value = "";
    } else {
      value += character;
    }
  }

  row.push(value);
  if (row.some((cell) => cell.trim() !== "")) {
    rows.push(row);
  }

  if (rows.length === 0) {
    return [];
  }

  const headers = rows[0].map((header) => header.trim());
  const requiredHeaders = ["id", "foreign", "japanese", "romanization", "grammar"];
  if (!requiredHeaders.every((header) => headers.includes(header))) {
    throw new Error("cards.csvに必要な列がありません。");
  }

  return rows.slice(1).map((cells) =>
    Object.fromEntries(
      headers.map((header, index) => [header, (cells[index] ?? "").trim()]),
    ),
  );
}

function splitPipeRow(text) {
  const cells = [""];

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const nextCharacter = text[index + 1];
    if (character === "\\" && nextCharacter === "n") {
      cells[cells.length - 1] += "\n";
      index += 1;
    } else if (character === "\\" && ["\\", "|"].includes(nextCharacter)) {
      cells[cells.length - 1] += nextCharacter;
      index += 1;
    } else if (character === "|") {
      cells.push("");
    } else {
      cells[cells.length - 1] += character;
    }
  }
  return cells;
}

function splitBulkRow(text) {
  return text.includes("\t") ? text.split("\t") : splitPipeRow(text);
}

function escapeBulkCell(value) {
  return String(value ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replace(/\r?\n/g, "\\n");
}

// メモへ保存し、同じ一括登録欄へ戻せる「|」区切りの文章を作ります。
export function formatBulkCards(cards) {
  const safeCards = Array.isArray(cards) ? cards : [];
  const rows = safeCards.map((card) => {
    const cells = [card.foreign, card.japanese, card.romanization, card.grammar].map(
      escapeBulkCell,
    );
    while (cells.length > 1 && cells[cells.length - 1] === "") {
      cells.pop();
    }
    return cells.join("|");
  });

  return ["外国語|日本語訳|読み方|メモ", ...rows].join("\n");
}

// スマホ向けの「|」区切り、または表計算ソフトのタブ区切りをカードへ変換します。
export function parseBulkCards(pastedText, limit = 200) {
  if (typeof pastedText !== "string") {
    throw new Error("貼り付けた内容を読み取れませんでした。");
  }

  const rows = pastedText
    .split(/\r?\n/)
    .map((text, index) => ({ text, lineNumber: index + 1 }))
    .filter((row) => row.text.trim() !== "");

  if (rows.length === 0) {
    return [];
  }

  const firstCells = splitBulkRow(rows[0].text).map((cell) => cell.trim().toLowerCase());
  const firstIsHeader =
    (firstCells[0] === "foreign" && firstCells[1] === "japanese") ||
    (firstCells[0] === "外国語" && firstCells[1] === "日本語訳");
  const contentRows = firstIsHeader ? rows.slice(1) : rows;

  if (contentRows.length > limit) {
    throw new Error(`一度に登録できるのは${limit}枚までです。`);
  }

  return contentRows.map(({ text, lineNumber }) => {
    const cells = splitBulkRow(text);
    if (cells.length > 4) {
      throw new Error(`${lineNumber}行目の列が多すぎます。4列以内にしてください。`);
    }

    const [foreign = "", japanese = "", romanization = "", grammar = ""] = cells.map(
      (cell) => cell.trim(),
    );
    if ([foreign, japanese, romanization, grammar].every((value) => value === "")) {
      throw new Error(`${lineNumber}行目に登録できる内容がありません。`);
    }

    return {
      foreign,
      japanese,
      romanization,
      grammar,
      is_draft: foreign === "" || japanese === "",
    };
  });
}

export function buildGoogleTranslateUrl(
  text,
  baseUrl = APP_CONFIG.googleTranslateUrl,
) {
  const url = new URL(baseUrl);
  url.search = "";
  url.searchParams.set("sl", "auto");
  url.searchParams.set("tl", "ja");
  url.searchParams.set("text", String(text ?? ""));
  url.searchParams.set("op", "translate");
  return url.toString();
}

function normalizeCardSearchText(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase("ja");
}

// 空白で区切った複数の言葉にも対応し、教材内容の4項目すべてから探します。
export function filterCards(cards, query) {
  const safeCards = Array.isArray(cards) ? cards : [];
  const terms = normalizeCardSearchText(query).trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0) {
    return safeCards;
  }

  return safeCards.filter((card) => {
    const searchableText = normalizeCardSearchText(
      [card.foreign, card.japanese, card.romanization, card.grammar].join("\n"),
    );
    return terms.every((term) => searchableText.includes(term));
  });
}

// カード一覧を10枚ずつに分けます。保存処理とは無関係な表示専用の関数です。
export function paginateCards(cards, requestedPage, pageSize = 10) {
  const safeCards = Array.isArray(cards) ? cards : [];
  const safePageSize = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 10;
  const totalPages = Math.max(1, Math.ceil(safeCards.length / safePageSize));
  const numericPage = Number.isFinite(Number(requestedPage))
    ? Math.floor(Number(requestedPage))
    : 1;
  const currentPage = Math.min(Math.max(numericPage, 1), totalPages);
  const startIndex = (currentPage - 1) * safePageSize;

  return {
    items: safeCards.slice(startIndex, startIndex + safePageSize),
    currentPage,
    totalPages,
  };
}

function createReviewId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  return `review-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function startBrowserApp() {
  const elements = {
    appShell: document.querySelector("#appShell"),
    appVersion: document.querySelector("#appVersion"),
    updateIndicator: document.querySelector("#updateIndicator"),
    updateIndicatorText: document.querySelector("#updateIndicatorText"),
    studyArea: document.querySelector("#studyArea"),
    studyControls: document.querySelector("#studyControls"),
    resultArea: document.querySelector("#resultArea"),
    manageArea: document.querySelector("#manageArea"),
    studyTabButton: document.querySelector("#studyTabButton"),
    reviewNowButton: document.querySelector("#reviewNowButton"),
    manageTabButton: document.querySelector("#manageTabButton"),
    languageSwitcher: document.querySelector("#languageSwitcher"),
    activeLanguageName: document.querySelector("#activeLanguageName"),
    languagePosition: document.querySelector("#languagePosition"),
    previousLanguageButton: document.querySelector("#previousLanguageButton"),
    nextLanguageButton: document.querySelector("#nextLanguageButton"),
    progress: document.querySelector("#progress"),
    foreignText: document.querySelector("#foreignText"),
    copyQuestionButton: document.querySelector("#copyQuestionButton"),
    answerContent: document.querySelector("#answerContent"),
    japaneseText: document.querySelector("#japaneseText"),
    romanizationRow: document.querySelector("#romanizationRow"),
    romanizationText: document.querySelector("#romanizationText"),
    grammarRow: document.querySelector("#grammarRow"),
    grammarText: document.querySelector("#grammarText"),
    statusMessage: document.querySelector("#statusMessage"),
    todayMistakes: document.querySelector("#todayMistakes"),
    todayMistakesCount: document.querySelector("#todayMistakesCount"),
    todayMistakesList: document.querySelector("#todayMistakesList"),
    todayStudied: document.querySelector("#todayStudied"),
    todayStudiedCount: document.querySelector("#todayStudiedCount"),
    todayStudiedList: document.querySelector("#todayStudiedList"),
    learningStats: document.querySelector("#learningStats"),
    learningStatsTotalReviews: document.querySelector("#learningStatsTotalReviews"),
    learningStatsCards: document.querySelector("#learningStatsCards"),
    learningStatsToday: document.querySelector("#learningStatsToday"),
    learningStatsChart: document.querySelector("#learningStatsChart"),
    showAnswerButton: document.querySelector("#showAnswerButton"),
    ratingControls: document.querySelector("#ratingControls"),
    ratingButtons: [...document.querySelectorAll("[data-rating]")],
    resultTotal: document.querySelector("#resultTotal"),
    resultAgain: document.querySelector("#resultAgain"),
    resultHard: document.querySelector("#resultHard"),
    resultNormal: document.querySelector("#resultNormal"),
    resultEasy: document.querySelector("#resultEasy"),
    nextSetButton: document.querySelector("#nextSetButton"),
    resultStatus: document.querySelector("#resultStatus"),
    cardCount: document.querySelector("#cardCount"),
    cardFormPanel: document.querySelector("#cardFormPanel"),
    cardFormSummaryLabel: document.querySelector("#cardFormSummaryLabel"),
    cardForm: document.querySelector("#cardForm"),
    formTitle: document.querySelector("#formTitle"),
    foreignInput: document.querySelector("#foreignInput"),
    japaneseInput: document.querySelector("#japaneseInput"),
    romanizationInput: document.querySelector("#romanizationInput"),
    grammarInput: document.querySelector("#grammarInput"),
    cancelEditButton: document.querySelector("#cancelEditButton"),
    saveDraftButton: document.querySelector("#saveDraftButton"),
    saveCardButton: document.querySelector("#saveCardButton"),
    bulkImportPanel: document.querySelector("#bulkImportPanel"),
    bulkImportForm: document.querySelector("#bulkImportForm"),
    bulkInput: document.querySelector("#bulkInput"),
    importBulkButton: document.querySelector("#importBulkButton"),
    copyAllCardsButton: document.querySelector("#copyAllCardsButton"),
    copyLanguageButtons: document.querySelector("#copyLanguageButtons"),
    bulkStatus: document.querySelector("#bulkStatus"),
    copyStatus: document.querySelector("#copyStatus"),
    manageStatus: document.querySelector("#manageStatus"),
    cardSearchInput: document.querySelector("#cardSearchInput"),
    cardSearchResult: document.querySelector("#cardSearchResult"),
    cardList: document.querySelector("#cardList"),
    cardListTitle: document.querySelector("#cardListTitle"),
    cardPagination: document.querySelector("#cardPagination"),
    previousPageButton: document.querySelector("#previousPageButton"),
    nextPageButton: document.querySelector("#nextPageButton"),
    pageIndicator: document.querySelector("#pageIndicator"),
    deleteDialog: document.querySelector("#deleteDialog"),
    deleteCardPreview: document.querySelector("#deleteCardPreview"),
    deleteDialogStatus: document.querySelector("#deleteDialogStatus"),
    cancelDeleteButton: document.querySelector("#cancelDeleteButton"),
    confirmDeleteButton: document.querySelector("#confirmDeleteButton"),
    settingsButton: document.querySelector("#settingsButton"),
    settingsDialog: document.querySelector("#settingsDialog"),
    settingsHomeView: document.querySelector("#settingsHomeView"),
    manualView: document.querySelector("#manualView"),
    closeSettingsButtons: [...document.querySelectorAll("[data-close-settings]")],
    soundEnabledToggle: document.querySelector("#soundEnabledToggle"),
    soundVolumeSlider: document.querySelector("#soundVolumeSlider"),
    soundVolumeValue: document.querySelector("#soundVolumeValue"),
    previewSoundButton: document.querySelector("#previewSoundButton"),
    reviewTimeEnabledToggle: document.querySelector("#reviewTimeEnabledToggle"),
    reviewTimeInput: document.querySelector("#reviewTimeInput"),
    wallpaperInput: document.querySelector("#wallpaperInput"),
    wallpaperSelectLabel: document.querySelector("#wallpaperSelectLabel"),
    resetWallpaperButton: document.querySelector("#resetWallpaperButton"),
    wallpaperPreview: document.querySelector("#wallpaperPreview"),
    wallpaperModeLabel: document.querySelector("#wallpaperModeLabel"),
    wallpaperStatus: document.querySelector("#wallpaperStatus"),
    openManualButton: document.querySelector("#openManualButton"),
    manualBackButton: document.querySelector("#manualBackButton"),
    settingsStatus: document.querySelector("#settingsStatus"),
    settingsAppVersion: document.querySelector("#settingsAppVersion"),
    checkUpdateButton: document.querySelector("#checkUpdateButton"),
    updateStatus: document.querySelector("#updateStatus"),
    githubLinks: [...document.querySelectorAll("[data-github-link]")],
    resetLearningButton: document.querySelector("#resetLearningButton"),
    deleteAllCardsButton: document.querySelector("#deleteAllCardsButton"),
    dataConfirmDialog: document.querySelector("#dataConfirmDialog"),
    dataConfirmTitle: document.querySelector("#dataConfirmTitle"),
    dataConfirmDescription: document.querySelector("#dataConfirmDescription"),
    dataConfirmPhrase: document.querySelector("#dataConfirmPhrase"),
    dataConfirmInput: document.querySelector("#dataConfirmInput"),
    dataConfirmStatus: document.querySelector("#dataConfirmStatus"),
    cancelDataActionButton: document.querySelector("#cancelDataActionButton"),
    confirmDataActionButton: document.querySelector("#confirmDataActionButton"),
  };

  const session = {
    cards: [],
    currentIndex: 0,
    ratingCounts: { 1: 0, 3: 0, 4: 0, 5: 0 },
    mode: "scheduled",
    completionSoundPlayed: false,
    needsReload: false,
    isSaving: false,
  };

  const management = {
    cards: [],
    editingCardId: null,
    pendingDeleteId: null,
    currentPage: 1,
    searchQuery: "",
  };

  const languageState = {
    available: [],
    selected: "other",
    swipeStart: null,
    isChanging: false,
  };

  const pullToUpdate = {
    startX: 0,
    startY: 0,
    distance: 0,
    tracking: false,
    isUpdating: false,
  };
  const PULL_UPDATE_THRESHOLD = 72;

  let soundSettings = { enabled: true, volume: 30 };
  let reviewTimeSettings = { enabled: false, time: "09:00" };
  let customWallpaperIsActive = false;
  let pendingDataAction = null;
  let swipeStart = null;
  let suppressQuestionLinkClick = false;

  function setStatus(message = "") {
    elements.statusMessage.textContent = message;
  }

  function renderTodayMistakes(cards) {
    const mistakes = Array.isArray(cards) ? cards : [];
    elements.todayMistakes.hidden = mistakes.length === 0;
    elements.todayMistakesCount.textContent = `${mistakes.length}枚`;
    elements.todayMistakesList.replaceChildren();

    for (const card of mistakes) {
      const item = document.createElement("article");
      item.className = "today-mistake-item";

      const foreign = document.createElement("strong");
      foreign.textContent = card.foreign || "（外国語は未入力）";
      const japanese = document.createElement("span");
      japanese.textContent = card.japanese || "（日本語訳は未入力）";
      item.append(foreign, japanese);
      elements.todayMistakesList.append(item);
    }
  }

  function renderTodayStudied(cards) {
    const studiedCards = Array.isArray(cards) ? cards : [];
    elements.todayStudied.hidden = false;
    elements.todayStudiedCount.textContent = `${studiedCards.length}枚`;
    elements.todayStudiedList.replaceChildren();

    if (studiedCards.length === 0) {
      const emptyMessage = document.createElement("p");
      emptyMessage.className = "today-studied-empty";
      emptyMessage.textContent = "この言語では、今日の学習はまだありません。";
      elements.todayStudiedList.append(emptyMessage);
      return;
    }

    for (const card of studiedCards) {
      const item = document.createElement("article");
      item.className = "today-studied-item";

      const foreign = document.createElement("strong");
      foreign.textContent = card.foreign || "（外国語は未入力）";
      const japanese = document.createElement("span");
      japanese.textContent = card.japanese || "（日本語訳は未入力）";

      const details = document.createElement("small");
      const reviewedAt = new Date(card.last_reviewed_at);
      const timeText = Number.isNaN(reviewedAt.getTime())
        ? ""
        : reviewedAt.toLocaleTimeString("ja-JP", {
            hour: "2-digit",
            minute: "2-digit",
          });
      const ratingText = RATING_LABELS[card.last_rating] ?? "学習済み";
      details.textContent = [timeText, ratingText].filter(Boolean).join("・");
      details.dataset.rating = String(card.last_rating ?? "");

      item.append(foreign, japanese, details);
      elements.todayStudiedList.append(item);
    }
  }

  function renderLearningStats(stats = {}) {
    const totalReviews = Number(stats.totalReviews) || 0;
    const studiedCards = Number(stats.studiedCards) || 0;
    const todayReviews = Number(stats.todayReviews) || 0;
    const daily = Array.isArray(stats.daily) ? stats.daily : [];
    const maximum = Math.max(1, ...daily.map((day) => Number(day.count) || 0));

    elements.learningStatsTotalReviews.textContent = String(totalReviews);
    elements.learningStatsCards.textContent = String(studiedCards);
    elements.learningStatsToday.textContent = String(todayReviews);
    elements.learningStatsChart.replaceChildren();
    elements.learningStatsChart.setAttribute(
      "aria-label",
      `直近7日間の学習回数。合計${daily.reduce(
        (sum, day) => sum + (Number(day.count) || 0),
        0,
      )}回`,
    );

    for (const day of daily) {
      const count = Number(day.count) || 0;
      const column = document.createElement("div");
      column.className = "learning-chart-column";
      column.setAttribute("aria-label", `${day.label}は${count}回`);

      const value = document.createElement("strong");
      value.textContent = String(count);

      const track = document.createElement("div");
      track.className = "learning-chart-track";
      const bar = document.createElement("span");
      bar.className = "learning-chart-bar";
      bar.classList.toggle("is-empty", count === 0);
      bar.style.height = count === 0 ? "2px" : `${(count / maximum) * 100}%`;
      track.append(bar);

      const label = document.createElement("small");
      label.textContent = String(day.label ?? "");
      column.append(value, track, label);
      elements.learningStatsChart.append(column);
    }
  }

  async function refreshTodayStudyLists() {
    try {
      const [mistakes, studiedCards, learningStats] = await Promise.all([
        store.getTodayMistakeCards(languageState.selected),
        store.getTodayStudiedCards(languageState.selected),
        store.getLearningStats(languageState.selected),
      ]);
      renderTodayMistakes(mistakes);
      renderTodayStudied(studiedCards);
      renderLearningStats(learningStats);
      return true;
    } catch (error) {
      console.error(error);
      renderTodayMistakes([]);
      renderTodayStudied([]);
      renderLearningStats();
      return false;
    }
  }

  function setRatingButtonsDisabled(disabled) {
    for (const button of elements.ratingButtons) {
      button.disabled = disabled;
    }
  }

  function setActiveTab(tabName) {
    const studyIsActive = tabName === "study";
    const reviewIsActive = tabName === "review";
    const manageIsActive = tabName === "manage";
    elements.studyTabButton.classList.toggle("is-active", studyIsActive);
    elements.studyTabButton.setAttribute("aria-pressed", String(studyIsActive));
    elements.reviewNowButton.classList.toggle("is-active", reviewIsActive);
    elements.reviewNowButton.setAttribute("aria-pressed", String(reviewIsActive));
    elements.manageTabButton.classList.toggle("is-active", manageIsActive);
    elements.manageTabButton.setAttribute("aria-pressed", String(manageIsActive));
  }

  function renderLanguageSwitcher() {
    const languages = languageState.available;
    const currentIndex = languages.findIndex(
      (language) => language.code === languageState.selected,
    );
    const current = languages[currentIndex];
    const hasMultipleLanguages = languages.length > 1;

    elements.activeLanguageName.textContent = current
      ? `${current.label}（${current.count}枚）`
      : "カードなし";
    elements.languagePosition.textContent = current
      ? `${currentIndex + 1} / ${languages.length}${
          hasMultipleLanguages ? "・ここを左右スワイプ" : ""
        }`
      : "カードを登録すると自動判定します";
    elements.previousLanguageButton.disabled =
      !hasMultipleLanguages || languageState.isChanging;
    elements.nextLanguageButton.disabled =
      !hasMultipleLanguages || languageState.isChanging;
  }

  function updateLanguageOptions(cards) {
    const counts = new Map();
    for (const card of Array.isArray(cards) ? cards : []) {
      const code = card.language ?? detectCardLanguage(card.foreign);
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }

    languageState.available = LANGUAGE_DEFINITIONS
      .filter((language) => (counts.get(language.code) ?? 0) > 0)
      .map((language) => ({
        ...language,
        count: counts.get(language.code),
      }));
    if (
      !languageState.available.some(
        (language) => language.code === languageState.selected,
      )
    ) {
      languageState.selected = languageState.available[0]?.code ?? "other";
    }
    renderLanguageSwitcher();
  }

  async function selectLanguage(code) {
    if (
      session.isSaving ||
      languageState.isChanging ||
      !languageState.available.some((language) => language.code === code)
    ) {
      return;
    }

    languageState.selected = code;
    languageState.isChanging = true;
    management.currentPage = 1;
    renderLanguageSwitcher();
    try {
      if (getActiveTabName() === "manage") {
        session.needsReload = true;
        renderManagedCards();
      } else {
        elements.progress.textContent = "準備中";
        await beginSet(session.mode);
      }
    } catch (error) {
      console.error(error);
      setStatus(
        error instanceof Error ? error.message : "言語を切り替えられませんでした。",
      );
    } finally {
      languageState.isChanging = false;
      renderLanguageSwitcher();
    }
  }

  function selectAdjacentLanguage(direction) {
    const languages = languageState.available;
    if (languages.length < 2) {
      return;
    }
    const currentIndex = Math.max(
      0,
      languages.findIndex((language) => language.code === languageState.selected),
    );
    const nextIndex =
      (currentIndex + direction + languages.length) % languages.length;
    void selectLanguage(languages[nextIndex].code);
  }

  function setManageStatus(message = "", isError = false) {
    elements.manageStatus.textContent = message;
    elements.manageStatus.classList.toggle("is-error", isError);
  }

  function setBulkStatus(message = "", isError = false) {
    elements.bulkStatus.textContent = message;
    elements.bulkStatus.classList.toggle("is-error", isError);
  }

  function setCopyStatus(message = "", isError = false) {
    elements.copyStatus.textContent = message;
    elements.copyStatus.classList.toggle("is-error", isError);
  }

  function setSettingsStatus(message = "", isError = false) {
    elements.settingsStatus.textContent = message;
    elements.settingsStatus.classList.toggle("is-error", isError);
  }

  function setUpdateStatus(message = "", isError = false) {
    elements.updateStatus.textContent = message;
    elements.updateStatus.classList.toggle("is-error", isError);
  }

  function showUpdateIndicator(message, distance = PULL_UPDATE_THRESHOLD) {
    elements.updateIndicator.hidden = false;
    elements.updateIndicatorText.textContent = message;
    elements.updateIndicator.style.setProperty(
      "--pull-distance",
      `${Math.max(0, Math.min(distance, 100))}px`,
    );
  }

  function hideUpdateIndicator() {
    if (pullToUpdate.isUpdating) {
      return;
    }
    elements.updateIndicator.hidden = true;
    elements.updateIndicator.style.removeProperty("--pull-distance");
  }

  function renderUpdateState(updateState) {
    const currentVersion = updateState.currentVersion || "-";
    elements.settingsAppVersion.textContent = `v${currentVersion}`;
    elements.appVersion.textContent = `v${currentVersion}`;
    elements.appVersion.classList.toggle(
      "has-update",
      Boolean(updateState.updateAvailable),
    );

    if (updateState.updateAvailable) {
      elements.appVersion.textContent = `v${currentVersion}・更新あり`;
      setUpdateStatus(
        `v${updateState.publishedVersion}を利用できます。「更新する」を押してください。`,
      );
    }
  }

  async function checkForAppUpdate({ apply = false, quiet = false } = {}) {
    if (pullToUpdate.isUpdating) {
      return;
    }

    pullToUpdate.isUpdating = true;
    elements.checkUpdateButton.disabled = true;
    if (!quiet) {
      showUpdateIndicator("更新を確認しています…");
    }
    if (!quiet) {
      setUpdateStatus("公開中のバージョンを確認しています…");
    }

    try {
      await registerAppServiceWorker();
      if (!apply) {
        const updateState = await getAppUpdateState();
        renderUpdateState(updateState);
        if (!quiet && !updateState.updateAvailable) {
          setUpdateStatus(`v${updateState.currentVersion}が最新版です。`);
        }
        return;
      }

      const updateState = await applyAppUpdate((foundState) => {
        renderUpdateState(foundState);
        showUpdateIndicator(`v${foundState.publishedVersion}へ更新しています…`);
        setUpdateStatus(
          `v${foundState.publishedVersion}へ更新しています。画面が自動で開き直します。`,
        );
      });
      renderUpdateState(updateState);
      if (updateState.status === "current") {
        showUpdateIndicator("最新版です");
        setUpdateStatus(`v${updateState.currentVersion}が最新版です。`);
      }
    } catch (error) {
      console.error("アプリを更新できませんでした。", error);
      const message =
        error instanceof Error
          ? error.message
          : "更新を確認できませんでした。通信状態を確認してください。";
      if (!quiet) {
        showUpdateIndicator("更新を確認できませんでした");
        setUpdateStatus(message, true);
      }
    } finally {
      pullToUpdate.isUpdating = false;
      elements.checkUpdateButton.disabled = false;
      if (!quiet) {
        globalThis.setTimeout(hideUpdateIndicator, 1400);
      }
    }
  }

  function renderQuestion(text, isActiveCard = false) {
    const question = String(text ?? "");
    elements.foreignText.textContent = question;
    elements.copyQuestionButton.hidden = !isActiveCard || question === "";
    elements.copyQuestionButton.disabled = false;

    if (isActiveCard && question !== "") {
      elements.foreignText.href = buildGoogleTranslateUrl(question);
      elements.foreignText.setAttribute(
        "aria-label",
        `${question}をGoogle翻訳で検索`,
      );
      return;
    }

    elements.foreignText.removeAttribute("href");
    elements.foreignText.removeAttribute("aria-label");
  }

  function renderSoundSettings() {
    elements.soundEnabledToggle.checked = soundSettings.enabled;
    elements.soundVolumeSlider.value = String(soundSettings.volume);
    elements.soundVolumeValue.textContent = `${soundSettings.volume}%`;
    configureSound(soundSettings);
  }

  async function loadSoundSettings() {
    try {
      soundSettings = await store.getSoundSettings();
      renderSoundSettings();
      return true;
    } catch (error) {
      console.error(error);
      renderSoundSettings();
      return false;
    }
  }

  async function persistSoundSettings(changes, successMessage) {
    try {
      soundSettings = await store.saveSoundSettings(changes);
      renderSoundSettings();
      setSettingsStatus(successMessage);
      return true;
    } catch (error) {
      console.error(error);
      await loadSoundSettings();
      setSettingsStatus("設定を保存できませんでした。", true);
      return false;
    }
  }

  function renderReviewTimeSettings() {
    elements.reviewTimeEnabledToggle.checked = reviewTimeSettings.enabled;
    elements.reviewTimeInput.value = reviewTimeSettings.time;
    elements.reviewTimeInput.disabled = !reviewTimeSettings.enabled;
  }

  async function loadReviewTimeSettings() {
    try {
      reviewTimeSettings = await store.getReviewTimeSettings();
      renderReviewTimeSettings();
      return true;
    } catch (error) {
      console.error(error);
      renderReviewTimeSettings();
      return false;
    }
  }

  async function persistReviewTimeSettings(changes, successMessage) {
    try {
      reviewTimeSettings = await store.saveReviewTimeSettings(changes);
      renderReviewTimeSettings();
      setSettingsStatus(successMessage);
      return true;
    } catch (error) {
      console.error(error);
      await loadReviewTimeSettings();
      setSettingsStatus("復習時刻を保存できませんでした。", true);
      return false;
    }
  }

  function setWallpaperStatus(message = "", isError = false) {
    elements.wallpaperStatus.textContent = message;
    elements.wallpaperStatus.classList.toggle("is-error", isError);
  }

  function renderWallpaperSettings(hasCustomWallpaper) {
    customWallpaperIsActive = hasCustomWallpaper;
    elements.wallpaperModeLabel.textContent = hasCustomWallpaper
      ? "この端末で選んだ写真"
      : "時間帯で自動切り替え";
    elements.wallpaperPreview.classList.toggle(
      "has-custom-wallpaper",
      hasCustomWallpaper,
    );
    elements.resetWallpaperButton.disabled = !hasCustomWallpaper;
  }

  function setWallpaperControlsBusy(isBusy) {
    elements.wallpaperInput.disabled = isBusy;
    elements.wallpaperSelectLabel.classList.toggle("is-disabled", isBusy);
    elements.resetWallpaperButton.disabled =
      isBusy || !customWallpaperIsActive;
  }

  async function loadCustomWallpaper() {
    try {
      const imageBlob = await store.getCustomWallpaper();
      if (imageBlob) {
        applyCustomWallpaper(imageBlob);
        renderWallpaperSettings(true);
      } else {
        useTimeWallpaper();
        renderWallpaperSettings(false);
      }
      return true;
    } catch (error) {
      console.error(error);
      useTimeWallpaper();
      renderWallpaperSettings(false);
      setWallpaperStatus(
        error instanceof Error ? error.message : "保存した壁紙を読み込めませんでした。",
        true,
      );
      return false;
    }
  }

  function showSettingsHome() {
    elements.manualView.hidden = true;
    elements.settingsHomeView.hidden = false;
  }

  function showManual() {
    elements.settingsHomeView.hidden = true;
    elements.manualView.hidden = false;
    elements.manualView.scrollTop = 0;
  }

  function resetPageScroll() {
    if (document.scrollingElement) {
      document.scrollingElement.scrollTop = 0;
      document.scrollingElement.scrollLeft = 0;
    }
    elements.manageArea.scrollTop = 0;
  }

  function getActiveTabName() {
    if (elements.reviewNowButton.classList.contains("is-active")) {
      return "review";
    }
    if (elements.manageTabButton.classList.contains("is-active")) {
      return "manage";
    }
    return "study";
  }

  function swipeNavigationIsBlocked(target) {
    const studyInteractionIsBlocked = isStudySwipeBlocked(session.isSaving);
    const dialogIsOpen =
      elements.settingsDialog.open ||
      elements.deleteDialog.open ||
      elements.dataConfirmDialog.open;
    const interactiveTarget =
      target instanceof Element
        ? target.closest("button, a, input, textarea, select, summary, dialog")
        : null;
    const targetIsInteractive = Boolean(
      interactiveTarget && !interactiveTarget.matches("[data-swipe-allowed]"),
    );
    const targetIsLanguageSwitcher = Boolean(
      target instanceof Element && target.closest("#languageSwitcher"),
    );
    return (
      studyInteractionIsBlocked ||
      dialogIsOpen ||
      targetIsInteractive ||
      targetIsLanguageSwitcher
    );
  }

  function navigateToTab(tabName) {
    const buttons = {
      study: elements.studyTabButton,
      review: elements.reviewNowButton,
      manage: elements.manageTabButton,
    };
    buttons[tabName]?.click();
  }

  function setupPullToUpdate() {
    document.addEventListener(
      "touchstart",
      (event) => {
        const target = event.target;
        const scrollTop = document.scrollingElement?.scrollTop ?? 0;
        const dialogIsOpen =
          elements.settingsDialog.open ||
          elements.deleteDialog.open ||
          elements.dataConfirmDialog.open;
        const startsOnControl =
          target instanceof Element &&
          Boolean(
            target.closest(
              "button, a, input, textarea, select, summary, dialog, #languageSwitcher",
            ),
          );

        if (
          pullToUpdate.isUpdating ||
          event.touches.length !== 1 ||
          scrollTop > 0 ||
          dialogIsOpen ||
          startsOnControl
        ) {
          pullToUpdate.tracking = false;
          return;
        }

        pullToUpdate.startX = event.touches[0].clientX;
        pullToUpdate.startY = event.touches[0].clientY;
        pullToUpdate.distance = 0;
        pullToUpdate.tracking = true;
      },
      { passive: true },
    );

    document.addEventListener(
      "touchmove",
      (event) => {
        if (!pullToUpdate.tracking || event.touches.length !== 1) {
          return;
        }

        const deltaX = event.touches[0].clientX - pullToUpdate.startX;
        const deltaY = event.touches[0].clientY - pullToUpdate.startY;
        if (deltaY <= 0 || deltaY < Math.abs(deltaX) * 1.3) {
          if (Math.abs(deltaX) > 18 || deltaY < -8) {
            pullToUpdate.tracking = false;
          }
          return;
        }

        pullToUpdate.distance = Math.min(100, deltaY * 0.55);
        showUpdateIndicator(
          pullToUpdate.distance >= PULL_UPDATE_THRESHOLD
            ? "離して更新"
            : "下に引いて更新",
          pullToUpdate.distance,
        );
        event.preventDefault();
      },
      { passive: false },
    );

    document.addEventListener("touchend", () => {
      if (!pullToUpdate.tracking) {
        return;
      }
      const shouldUpdate = pullToUpdate.distance >= PULL_UPDATE_THRESHOLD;
      pullToUpdate.tracking = false;
      pullToUpdate.distance = 0;
      if (shouldUpdate) {
        void checkForAppUpdate({ apply: true });
      } else {
        hideUpdateIndicator();
      }
    });

    document.addEventListener("touchcancel", () => {
      pullToUpdate.tracking = false;
      pullToUpdate.distance = 0;
      hideUpdateIndicator();
    });
  }

  function openDataConfirmation(actionName) {
    const action = DATA_ACTIONS[actionName];
    if (!action) {
      return;
    }

    pendingDataAction = actionName;
    elements.dataConfirmTitle.textContent = action.title;
    elements.dataConfirmDescription.textContent = action.description;
    elements.dataConfirmPhrase.textContent = action.phrase;
    elements.dataConfirmInput.value = "";
    elements.dataConfirmStatus.textContent = "";
    elements.confirmDataActionButton.textContent = action.buttonLabel;
    elements.confirmDataActionButton.disabled = true;
    elements.cancelDataActionButton.disabled = false;
    elements.dataConfirmDialog.showModal();
    elements.dataConfirmInput.focus({ preventScroll: true });
  }

  function closeDataConfirmation() {
    pendingDataAction = null;
    elements.dataConfirmInput.value = "";
    elements.dataConfirmStatus.textContent = "";
    if (elements.dataConfirmDialog.open) {
      elements.dataConfirmDialog.close();
    }
  }

  function markStudyDataForReload() {
    clearRetryList();
    session.cards = [];
    session.currentIndex = 0;
    session.ratingCounts = { 1: 0, 3: 0, 4: 0, 5: 0 };
    session.needsReload = true;
    session.isSaving = false;
  }

  async function copyTextToClipboard(text) {
    let clipboardError;
    if (globalThis.navigator?.clipboard?.writeText) {
      try {
        await globalThis.navigator.clipboard.writeText(text);
        return;
      } catch (error) {
        clipboardError = error;
      }
    }

    const helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    const copied = document.execCommand?.("copy") === true;
    helper.remove();

    if (!copied) {
      throw clipboardError ?? new Error("クリップボードを利用できません。");
    }
  }

  function showStudyScreen() {
    elements.studyArea.append(
      elements.todayStudied,
      elements.todayMistakes,
      elements.learningStats,
    );
    elements.resultArea.hidden = true;
    elements.manageArea.hidden = true;
    elements.studyArea.hidden = false;
    elements.studyControls.hidden = false;
    setActiveTab(session.mode === "manual" ? "review" : "study");
  }

  function showResultScreen() {
    elements.resultTotal.textContent = String(session.cards.length);
    elements.resultAgain.textContent = String(session.ratingCounts[1]);
    elements.resultHard.textContent = String(session.ratingCounts[3]);
    elements.resultNormal.textContent = String(session.ratingCounts[4]);
    elements.resultEasy.textContent = String(session.ratingCounts[5]);
    elements.resultStatus.textContent = "";
    elements.nextSetButton.disabled = false;
    elements.studyArea.hidden = true;
    elements.studyControls.hidden = true;
    elements.manageArea.hidden = true;
    elements.resultArea.append(
      elements.todayStudied,
      elements.todayMistakes,
      elements.learningStats,
    );
    elements.resultArea.hidden = false;
    elements.nextSetButton.textContent =
      session.mode === "manual" ? "もう一度自由復習" : "次のセットを始める";
    setActiveTab(session.mode === "manual" ? "review" : "study");
    elements.resultArea.focus?.();
    void updateBadge();
    if (!session.completionSoundPlayed) {
      session.completionSoundPlayed = true;
      globalThis.setTimeout(() => void playUiSound("complete"), 100);
    }
  }

  function resetCardForm() {
    management.editingCardId = null;
    elements.cardForm.reset();
    elements.cardFormPanel.open = false;
    elements.cardFormSummaryLabel.textContent = "一つだけ登録";
    elements.formTitle.textContent = "新しいカード";
    elements.saveDraftButton.textContent = "仮登録";
    elements.saveDraftButton.hidden = false;
    elements.saveCardButton.textContent = "本登録";
    elements.cancelEditButton.hidden = true;
  }

  function startEditingCard(card) {
    management.editingCardId = card.id;
    elements.cardFormPanel.open = true;
    elements.cardFormSummaryLabel.textContent = "カードを編集";
    elements.formTitle.textContent = card.is_draft ? "仮登録カードを編集" : "カードを編集";
    elements.saveDraftButton.textContent = "仮登録のまま保存";
    elements.saveDraftButton.hidden = card.is_draft !== true;
    elements.saveCardButton.textContent = card.is_draft ? "本登録して保存" : "変更を保存";
    elements.cancelEditButton.hidden = false;
    elements.foreignInput.value = card.foreign;
    elements.japaneseInput.value = card.japanese;
    elements.romanizationInput.value = card.romanization;
    elements.grammarInput.value = card.grammar;
    setManageStatus();
    elements.cardForm.scrollIntoView({ behavior: "smooth", block: "start" });
    elements.foreignInput.focus();
  }

  function openDeleteDialog(card) {
    management.pendingDeleteId = card.id;
    elements.deleteCardPreview.textContent =
      card.foreign || card.japanese || card.romanization || card.grammar || "仮登録カード";
    elements.deleteDialogStatus.textContent = "";
    elements.confirmDeleteButton.disabled = false;
    elements.deleteDialog.showModal();
  }

  function createCardItem(card) {
    const article = document.createElement("article");
    article.className = "card-item";
    article.classList.toggle("is-draft", card.is_draft === true);

    const menu = document.createElement("details");
    menu.className = "card-item-menu";

    const menuButton = document.createElement("summary");
    menuButton.className = "card-menu-button";
    menuButton.setAttribute(
      "aria-label",
      `${card.foreign || card.japanese || "カード"}の操作メニュー`,
    );

    const menuIcon = document.createElement("span");
    menuIcon.className = "card-menu-icon";
    menuIcon.setAttribute("aria-hidden", "true");
    for (let lineNumber = 0; lineNumber < 3; lineNumber += 1) {
      menuIcon.append(document.createElement("span"));
    }
    menuButton.append(menuIcon);

    const menuList = document.createElement("div");
    menuList.className = "card-menu-list";
    menuList.setAttribute("role", "menu");

    const editButton = document.createElement("button");
    editButton.className = "card-menu-action";
    editButton.type = "button";
    editButton.setAttribute("role", "menuitem");
    editButton.textContent = "編集";
    editButton.addEventListener("click", () => {
      menu.open = false;
      startEditingCard(card);
    });

    const copyButton = document.createElement("button");
    copyButton.className = "card-menu-action";
    copyButton.type = "button";
    copyButton.setAttribute("role", "menuitem");
    copyButton.textContent = "コピー";
    copyButton.addEventListener("click", async () => {
      menu.open = false;
      copyButton.disabled = true;
      try {
        await copyTextToClipboard(formatBulkCards([card]));
        setManageStatus(
          `「${card.foreign || card.japanese || "カード"}」をコピーしました。`,
        );
      } catch (error) {
        console.error(error);
        setManageStatus(
          "コピーできませんでした。ブラウザの許可を確認してください。",
          true,
        );
      } finally {
        copyButton.disabled = false;
      }
    });

    const deleteButton = document.createElement("button");
    deleteButton.className = "card-menu-action is-danger";
    deleteButton.type = "button";
    deleteButton.setAttribute("role", "menuitem");
    deleteButton.textContent = "削除";
    deleteButton.addEventListener("click", () => {
      menu.open = false;
      openDeleteDialog(card);
    });

    menuList.append(copyButton, editButton, deleteButton);
    menu.append(menuButton, menuList);
    menu.addEventListener("toggle", () => {
      article.classList.toggle("has-open-menu", menu.open);
      if (!menu.open) {
        return;
      }
      for (const openMenu of elements.cardList.querySelectorAll(
        ".card-item-menu[open]",
      )) {
        if (openMenu !== menu) {
          openMenu.open = false;
        }
      }
    });

    const content = document.createElement("div");
    content.className = "card-item-content";

    const badges = document.createElement("div");
    badges.className = "card-badges";

    const languageBadge = document.createElement("span");
    languageBadge.className = "language-badge";
    languageBadge.textContent = getLanguageLabel(
      card.language ?? detectCardLanguage(card.foreign),
    );
    badges.append(languageBadge);

    if (card.is_draft === true) {
      const draftBadge = document.createElement("span");
      draftBadge.className = "draft-badge";
      draftBadge.textContent = "仮登録";
      badges.append(draftBadge);
    }
    content.append(badges);

    const foreign = document.createElement("p");
    foreign.className = "card-item-foreign";
    foreign.textContent = card.foreign || "（外国語は未入力）";
    foreign.classList.toggle("is-missing", !card.foreign);

    const japanese = document.createElement("p");
    japanese.className = "card-item-japanese";
    japanese.textContent = card.japanese || "（日本語訳は未入力）";
    japanese.classList.toggle("is-missing", !card.japanese);

    content.append(foreign, japanese);

    if (card.romanization) {
      const romanization = document.createElement("p");
      romanization.className = "card-item-detail";
      romanization.textContent = `読み方: ${card.romanization}`;
      content.append(romanization);
    }

    if (card.grammar) {
      const grammar = document.createElement("p");
      grammar.className = "card-item-detail";
      grammar.textContent = `メモ: ${card.grammar}`;
      content.append(grammar);
    }

    article.append(menu, content);
    return article;
  }

  function renderManagedCards() {
    const languageCards = management.cards.filter(
      (card) =>
        (card.language ?? detectCardLanguage(card.foreign)) ===
        languageState.selected,
    );
    const filteredCards = filterCards(languageCards, management.searchQuery);
    const page = paginateCards(filteredCards, management.currentPage, 10);
    const hasSearchQuery = management.searchQuery.trim() !== "";
    management.currentPage = page.currentPage;
    const draftCount = languageCards.filter((card) => card.is_draft === true).length;
    elements.cardCount.textContent =
      draftCount > 0
        ? `${languageCards.length}枚（仮${draftCount}）`
        : `${languageCards.length}枚`;
    if (getActiveTabName() === "manage") {
      elements.progress.textContent = `${languageCards.length}枚`;
    }
    elements.cardList.replaceChildren();
    elements.cardSearchResult.textContent = hasSearchQuery
      ? `${filteredCards.length}枚見つかりました`
      : "";

    if (languageCards.length === 0) {
      const emptyMessage = document.createElement("p");
      emptyMessage.className = "empty-list";
      emptyMessage.textContent = "この言語の登録済みカードはありません。";
      elements.cardList.append(emptyMessage);
      elements.cardPagination.hidden = true;
      return;
    }

    if (filteredCards.length === 0) {
      const emptyMessage = document.createElement("p");
      emptyMessage.className = "empty-list";
      emptyMessage.textContent = "検索に一致するカードはありません。";
      elements.cardList.append(emptyMessage);
      elements.cardPagination.hidden = true;
      return;
    }

    for (const card of page.items) {
      elements.cardList.append(createCardItem(card));
    }

    elements.pageIndicator.textContent = `${page.currentPage} / ${page.totalPages}`;
    elements.previousPageButton.disabled = page.currentPage === 1;
    elements.nextPageButton.disabled = page.currentPage === page.totalPages;
    elements.cardPagination.hidden = page.totalPages <= 1;
  }

  function renderCopyLanguageButtons(cards) {
    const safeCards = Array.isArray(cards) ? cards : [];
    elements.copyLanguageButtons.replaceChildren();

    for (const language of LANGUAGE_DEFINITIONS) {
      const languageCards = safeCards.filter(
        (card) =>
          (card.language ?? detectCardLanguage(card.foreign)) === language.code,
      );
      if (languageCards.length === 0) {
        continue;
      }

      const button = document.createElement("button");
      button.className = "secondary-button copy-language-button";
      button.type = "button";
      button.textContent = `${language.label}（${languageCards.length}枚）をコピー`;
      button.addEventListener("click", async () => {
        button.disabled = true;
        setCopyStatus(`${language.label}のカードを準備しています…`);
        try {
          await copyTextToClipboard(formatBulkCards(languageCards));
          setCopyStatus(
            `${language.label}のカード${languageCards.length}枚をコピーしました。`,
          );
        } catch (error) {
          console.error(error);
          setCopyStatus(
            "コピーできませんでした。ブラウザの許可を確認してください。",
            true,
          );
        } finally {
          button.disabled = false;
        }
      });
      elements.copyLanguageButtons.append(button);
    }
  }

  async function loadManagedCards() {
    const previousLanguage = languageState.selected;
    management.cards = await store.getAllCards();
    updateLanguageOptions(management.cards);
    renderCopyLanguageButtons(management.cards);
    if (previousLanguage !== languageState.selected) {
      session.needsReload = true;
    }
    renderManagedCards();
    const visibleCount = management.cards.filter(
      (card) => card.language === languageState.selected,
    ).length;
    elements.progress.textContent = `${visibleCount}枚`;
  }

  async function showManagementScreen() {
    elements.studyArea.hidden = true;
    elements.resultArea.hidden = true;
    elements.studyControls.hidden = true;
    elements.manageArea.hidden = false;
    resetPageScroll();
    setActiveTab("manage");
    elements.progress.textContent = "読み込み中";

    try {
      await loadManagedCards();
      elements.manageArea.focus({ preventScroll: true });
      resetPageScroll();
    } catch (error) {
      console.error(error);
      elements.progress.textContent = "読み込み失敗";
      setManageStatus(
        error instanceof Error ? error.message : "カード一覧を読み込めませんでした。",
        true,
      );
    }
  }

  function showCurrentStudyState() {
    if (session.cards.length === 0) {
      showNoCards();
    } else if (session.currentIndex >= session.cards.length) {
      showResultScreen();
    } else {
      showStudyScreen();
      renderCurrentCard();
    }
  }

  function updateActiveSetCard(updatedCard) {
    session.cards = session.cards.map((card) =>
      card.id === updatedCard.id ? { ...card, ...updatedCard } : card,
    );
  }

  function removeUnstudiedCardFromActiveSet(cardId) {
    const index = session.cards.findIndex((card) => card.id === cardId);
    if (index >= session.currentIndex) {
      session.cards.splice(index, 1);
    }
  }

  function renderCurrentCard() {
    const card = session.cards[session.currentIndex];
    if (!card) {
      showResultScreen();
      return;
    }

    elements.progress.textContent = `${session.currentIndex + 1} / ${session.cards.length}`;
    renderQuestion(card.foreign, true);
    elements.japaneseText.textContent = card.japanese;
    elements.romanizationText.textContent = card.romanization;
    elements.grammarText.textContent = card.grammar;
    elements.romanizationRow.hidden = !card.romanization;
    elements.grammarRow.hidden = !card.grammar;
    elements.answerContent.hidden = true;
    elements.ratingControls.hidden = true;
    elements.showAnswerButton.hidden = false;
    elements.showAnswerButton.disabled = false;
    setRatingButtonsDisabled(false);
    setStatus();
  }

  function showNoCards() {
    showStudyScreen();
    elements.progress.textContent = "0 / 0";
    renderQuestion(
      session.mode === "manual"
        ? `${getLanguageLabel(languageState.selected)}の本登録済みカードはありません`
        : `${getLanguageLabel(languageState.selected)}で現在学習できるカードはありません`,
    );
    elements.answerContent.hidden = true;
    elements.showAnswerButton.hidden = true;
    elements.ratingControls.hidden = true;
    elements.studyControls.hidden = true;
    setStatus(
      session.mode === "manual"
        ? "カードを本登録すると自由復習できます。"
        : "期限前でも「自由復習」から学習できます。",
    );
  }

  async function beginSet(mode = "scheduled") {
    // 読み込みに失敗したとき前の結果画面を残せるよう、先に一時変数へ入れます。
    const nextCards =
      mode === "manual"
        ? await store.getReviewCards(
            MAX_CARDS_PER_SET,
            languageState.selected,
          )
        : await buildStudySet(languageState.selected);
    session.cards = nextCards;
    session.currentIndex = 0;
    session.ratingCounts = { 1: 0, 3: 0, 4: 0, 5: 0 };
    session.mode = mode;
    session.completionSoundPlayed = false;
    session.needsReload = false;
    session.isSaving = false;

    if (session.cards.length === 0) {
      showNoCards();
    } else {
      showStudyScreen();
      renderCurrentCard();
    }
    await refreshTodayStudyLists();
  }

  async function initialize() {
    try {
      const response = await fetch("./cards.csv", { cache: "no-cache" });
      if (!response.ok) {
        throw new Error("cards.csvを読み込めませんでした。");
      }

      const importedCards = parseCsv(await response.text());
      await store.importCards(importedCards);
      updateLanguageOptions(await store.getAllCards());
      await beginSet("scheduled");
    } catch (error) {
      console.error(error);
      elements.progress.textContent = "読み込み失敗";
      renderQuestion("学習を開始できませんでした");
      elements.showAnswerButton.hidden = true;
      elements.studyControls.hidden = true;
      setStatus(error instanceof Error ? error.message : "予期しないエラーが起きました。");
    } finally {
      elements.studyArea.setAttribute("aria-busy", "false");
    }
  }

  elements.showAnswerButton.addEventListener("click", () => {
    void playUiSound("answer");
    elements.answerContent.hidden = false;
    elements.showAnswerButton.hidden = true;
    elements.ratingControls.hidden = false;
  });

  elements.foreignText.addEventListener("click", (event) => {
    if (suppressQuestionLinkClick) {
      event.preventDefault();
      suppressQuestionLinkClick = false;
    }
  });

  elements.copyQuestionButton.addEventListener("click", async () => {
    const question = session.cards[session.currentIndex]?.foreign;
    if (!question) {
      return;
    }

    elements.copyQuestionButton.disabled = true;
    try {
      await copyTextToClipboard(question);
      setStatus("問題文をコピーしました。");
    } catch (error) {
      console.error(error);
      setStatus("問題文をコピーできませんでした。ブラウザの許可を確認してください。");
    } finally {
      elements.copyQuestionButton.disabled = false;
    }
  });

  for (const button of elements.ratingButtons) {
    button.addEventListener("click", async () => {
      const card = session.cards[session.currentIndex];
      const rating = Number(button.dataset.rating);
      if (!card || !VALID_RATINGS.has(rating) || session.isSaving) {
        return;
      }

      void playUiSound(SOUND_KIND_BY_RATING[rating]);

      session.isSaving = true;
      setRatingButtonsDisabled(true);
      setStatus("保存しています…");

      try {
        const updatedCard = scheduleNext(card, rating, new Date(), reviewTimeSettings);
        await store.saveCard(updatedCard);
        await store.addReview({
          id: createReviewId(),
          card_id: card.id,
          rating,
          reviewed_at: new Date().toISOString(),
        });
        await refreshTodayStudyLists();
        updateRetryList(updatedCard, rating);
        session.ratingCounts[rating] += 1;
        session.currentIndex += 1;
        renderCurrentCard();
      } catch (error) {
        console.error(error);
        setStatus(error instanceof Error ? error.message : "保存中にエラーが起きました。");
        setRatingButtonsDisabled(false);
      } finally {
        session.isSaving = false;
      }
    });
  }

  elements.nextSetButton.addEventListener("click", async () => {
    elements.nextSetButton.disabled = true;
    elements.resultStatus.textContent = "次のカードを準備しています…";

    try {
      await beginSet(session.mode);
    } catch (error) {
      console.error(error);
      elements.resultStatus.textContent =
        error instanceof Error ? error.message : "次のセットを開始できませんでした。";
      elements.nextSetButton.disabled = false;
    }
  });

  elements.studyTabButton.addEventListener("click", async () => {
    if (session.mode === "scheduled" && !session.needsReload) {
      showCurrentStudyState();
      return;
    }

    elements.progress.textContent = "準備中";
    try {
      await beginSet("scheduled");
    } catch (error) {
      console.error(error);
      setStatus(error instanceof Error ? error.message : "学習を開始できませんでした。");
    }
  });

  elements.reviewNowButton.addEventListener("click", async () => {
    if (session.mode === "manual" && !session.needsReload) {
      showCurrentStudyState();
      return;
    }

    elements.progress.textContent = "準備中";
    setActiveTab("review");
    try {
      await beginSet("manual");
    } catch (error) {
      console.error(error);
      setStatus(error instanceof Error ? error.message : "自由復習を開始できませんでした。");
    }
  });

  elements.manageTabButton.addEventListener("click", () => {
    showManagementScreen();
  });

  elements.previousLanguageButton.addEventListener("click", () => {
    selectAdjacentLanguage(-1);
  });

  elements.nextLanguageButton.addEventListener("click", () => {
    selectAdjacentLanguage(1);
  });

  function tryLanguageSwipe(touch) {
    const start = languageState.swipeStart;
    if (!start || !touch || touch.identifier !== start.identifier) {
      return false;
    }
    const destination = getLanguageSwipeDestination(
      languageState.available,
      languageState.selected,
      touch.clientX - start.x,
      touch.clientY - start.y,
    );
    if (!destination) {
      return false;
    }
    languageState.swipeStart = null;
    void selectLanguage(destination);
    return true;
  }

  // iPhoneでは横移動中にpointercancelになる場合があるため、
  // 言語欄だけはtouchstart/touchendで開始位置と終了位置を比較します。
  elements.languageSwitcher.addEventListener("touchstart", (event) => {
    if (
      event.touches.length !== 1 ||
      (event.target instanceof Element && event.target.closest("button"))
    ) {
      languageState.swipeStart = null;
      return;
    }
    const touch = event.touches[0];
    languageState.swipeStart = {
      identifier: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
    };
  }, { passive: true });

  // 指を離す前にブラウザがタッチを取り消しても切り替わるよう、
  // 横へ50px以上動いた時点でも判定します。
  elements.languageSwitcher.addEventListener("touchmove", (event) => {
    const start = languageState.swipeStart;
    if (!start) {
      return;
    }
    const touch = Array.from(event.touches).find(
      (movingTouch) => movingTouch.identifier === start.identifier,
    );
    tryLanguageSwipe(touch);
  }, { passive: true });

  elements.languageSwitcher.addEventListener("touchend", (event) => {
    const start = languageState.swipeStart;
    const touch = Array.from(event.changedTouches).find(
      (changedTouch) => changedTouch.identifier === start?.identifier,
    );
    if (!tryLanguageSwipe(touch)) {
      languageState.swipeStart = null;
    }
  }, { passive: true });

  elements.languageSwitcher.addEventListener("touchcancel", () => {
    languageState.swipeStart = null;
  }, { passive: true });

  elements.appShell.addEventListener("pointerdown", (event) => {
    if (
      event.isPrimary === false ||
      (event.pointerType && event.pointerType !== "touch") ||
      swipeNavigationIsBlocked(event.target)
    ) {
      swipeStart = null;
      return;
    }

    swipeStart = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startedOnQuestionLink:
        event.target instanceof Element &&
        Boolean(event.target.closest("[data-swipe-allowed]")),
    };
  });

  elements.appShell.addEventListener("pointerup", (event) => {
    if (!swipeStart || event.pointerId !== swipeStart.pointerId) {
      return;
    }

    const startedOnQuestionLink = swipeStart.startedOnQuestionLink;
    const destination = getSwipeDestination(
      getActiveTabName(),
      event.clientX - swipeStart.x,
      event.clientY - swipeStart.y,
      swipeNavigationIsBlocked(event.target),
    );
    swipeStart = null;
    if (destination) {
      if (startedOnQuestionLink) {
        suppressQuestionLinkClick = true;
        globalThis.setTimeout(() => {
          suppressQuestionLinkClick = false;
        }, 0);
      }
      event.preventDefault();
      navigateToTab(destination);
    }
  });

  elements.appShell.addEventListener("pointercancel", () => {
    swipeStart = null;
  });

  elements.settingsButton.addEventListener("click", async () => {
    showSettingsHome();
    setSettingsStatus();
    if (!elements.settingsDialog.open) {
      elements.settingsDialog.showModal();
    }
    const [soundLoaded, reviewTimeLoaded, wallpaperLoaded] = await Promise.all([
      loadSoundSettings(),
      loadReviewTimeSettings(),
      loadCustomWallpaper(),
    ]);
    if (!soundLoaded || !reviewTimeLoaded || !wallpaperLoaded) {
      setSettingsStatus("保存済みの設定を読み込めませんでした。", true);
    }
  });

  for (const button of elements.closeSettingsButtons) {
    button.addEventListener("click", () => elements.settingsDialog.close());
  }

  elements.settingsDialog.addEventListener("close", showSettingsHome);
  elements.openManualButton.addEventListener("click", showManual);
  elements.manualBackButton.addEventListener("click", showSettingsHome);
  elements.checkUpdateButton.addEventListener("click", () => {
    void checkForAppUpdate({ apply: true });
  });

  elements.soundEnabledToggle.addEventListener("change", async () => {
    const enabled = elements.soundEnabledToggle.checked;
    await persistSoundSettings(
      { enabled },
      enabled ? "操作音をONにしました。" : "操作音をOFFにしました。",
    );
  });

  elements.soundVolumeSlider.addEventListener("input", () => {
    soundSettings = {
      ...soundSettings,
      volume: Number(elements.soundVolumeSlider.value),
    };
    elements.soundVolumeValue.textContent = `${soundSettings.volume}%`;
    configureSound(soundSettings);
  });

  elements.soundVolumeSlider.addEventListener("change", async () => {
    await persistSoundSettings(
      { volume: Number(elements.soundVolumeSlider.value) },
      `音量を${elements.soundVolumeSlider.value}%にしました。`,
    );
  });

  elements.previewSoundButton.addEventListener("click", async () => {
    if (!soundSettings.enabled) {
      setSettingsStatus("試聴するには操作音をONにしてください。", true);
      return;
    }
    if (soundSettings.volume === 0) {
      setSettingsStatus("音量が0%です。スライダーを上げてください。", true);
      return;
    }

    const played = await playUiSound("preview");
    setSettingsStatus(
      played ? "現在の音量で再生しました。" : "この端末では操作音を再生できませんでした。",
      !played,
    );
  });

  elements.reviewTimeEnabledToggle.addEventListener("change", async () => {
    const enabled = elements.reviewTimeEnabledToggle.checked;
    await persistReviewTimeSettings(
      { enabled },
      enabled
        ? `復習時刻を${reviewTimeSettings.time}にそろえます。`
        : "復習時刻の指定をOFFにしました。",
    );
  });

  elements.reviewTimeInput.addEventListener("change", async () => {
    const time = elements.reviewTimeInput.value;
    await persistReviewTimeSettings(
      { time },
      `復習時刻を${time}に変更しました。次に評価したカードから適用されます。`,
    );
  });

  elements.wallpaperInput.addEventListener("change", async () => {
    const file = elements.wallpaperInput.files?.[0];
    if (!file) {
      return;
    }

    setWallpaperControlsBusy(true);
    setWallpaperStatus("写真を壁紙用に準備しています…");
    try {
      const imageBlob = await prepareWallpaperImage(file);
      await store.saveCustomWallpaper(imageBlob);
      applyCustomWallpaper(imageBlob);
      renderWallpaperSettings(true);
      setWallpaperStatus("この端末の壁紙を変更しました。");
    } catch (error) {
      console.error(error);
      setWallpaperStatus(
        error instanceof Error ? error.message : "壁紙を変更できませんでした。",
        true,
      );
    } finally {
      elements.wallpaperInput.value = "";
      setWallpaperControlsBusy(false);
    }
  });

  elements.resetWallpaperButton.addEventListener("click", async () => {
    setWallpaperControlsBusy(true);
    setWallpaperStatus("自動壁紙に戻しています…");
    try {
      await store.deleteCustomWallpaper();
      useTimeWallpaper();
      renderWallpaperSettings(false);
      setWallpaperStatus("時間帯で変わる自動壁紙に戻しました。");
    } catch (error) {
      console.error(error);
      setWallpaperStatus(
        error instanceof Error ? error.message : "自動壁紙に戻せませんでした。",
        true,
      );
    } finally {
      setWallpaperControlsBusy(false);
    }
  });

  elements.resetLearningButton.addEventListener("click", () => {
    openDataConfirmation("resetLearning");
  });

  elements.deleteAllCardsButton.addEventListener("click", () => {
    openDataConfirmation("deleteAllCards");
  });

  elements.dataConfirmInput.addEventListener("input", () => {
    const action = DATA_ACTIONS[pendingDataAction];
    elements.confirmDataActionButton.disabled =
      !action || elements.dataConfirmInput.value !== action.phrase;
  });

  elements.cancelDataActionButton.addEventListener("click", closeDataConfirmation);
  elements.dataConfirmDialog.addEventListener("close", () => {
    pendingDataAction = null;
    elements.dataConfirmInput.value = "";
    elements.dataConfirmStatus.textContent = "";
  });

  elements.confirmDataActionButton.addEventListener("click", async () => {
    const actionName = pendingDataAction;
    const action = DATA_ACTIONS[actionName];
    if (!action || elements.dataConfirmInput.value !== action.phrase) {
      return;
    }

    elements.confirmDataActionButton.disabled = true;
    elements.cancelDataActionButton.disabled = true;
    elements.dataConfirmInput.disabled = true;
    elements.dataConfirmStatus.textContent = "処理しています…";

    try {
      const affectedCount =
        actionName === "deleteAllCards"
          ? await store.deleteAllCards()
          : await store.resetAllLearningProgress();
      markStudyDataForReload();
      management.currentPage = 1;
      resetCardForm();
      await loadManagedCards();
      await refreshTodayStudyLists();
      await updateBadge();
      closeDataConfirmation();
      setSettingsStatus(
        actionName === "deleteAllCards"
          ? `${affectedCount}枚のカードと復習履歴を削除しました。`
          : `${affectedCount}枚のカードの学習状況をリセットしました。`,
      );
    } catch (error) {
      console.error(error);
      elements.dataConfirmStatus.textContent =
        error instanceof Error ? error.message : "処理を完了できませんでした。";
    } finally {
      elements.dataConfirmInput.disabled = false;
      elements.cancelDataActionButton.disabled = false;
      const currentAction = DATA_ACTIONS[pendingDataAction];
      elements.confirmDataActionButton.disabled =
        !currentAction || elements.dataConfirmInput.value !== currentAction.phrase;
    }
  });

  elements.cardForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const saveAsDraft = event.submitter === elements.saveDraftButton;

    const changes = {
      foreign: elements.foreignInput.value.trim(),
      japanese: elements.japaneseInput.value.trim(),
      romanization: elements.romanizationInput.value.trim(),
      grammar: elements.grammarInput.value.trim(),
      is_draft: saveAsDraft,
    };

    const hasAnyContent = [
      changes.foreign,
      changes.japanese,
      changes.romanization,
      changes.grammar,
    ].some((value) => value !== "");

    if (saveAsDraft && !hasAnyContent) {
      setManageStatus("仮登録する内容を1つ以上入力してください。", true);
      elements.foreignInput.focus();
      return;
    }
    if (!saveAsDraft && (changes.foreign === "" || changes.japanese === "")) {
      setManageStatus("外国語と日本語訳は必ず入力してください。", true);
      (changes.foreign === "" ? elements.foreignInput : elements.japaneseInput).focus();
      return;
    }

    elements.saveCardButton.disabled = true;
    elements.saveDraftButton.disabled = true;
    elements.cancelEditButton.disabled = true;
    setManageStatus("保存しています…");

    try {
      let successMessage;
      if (management.editingCardId) {
        const updatedCard = await store.updateCard(management.editingCardId, changes);
        updateActiveSetCard(updatedCard);
        languageState.selected = updatedCard.language;
        session.needsReload = true;
        successMessage = saveAsDraft
          ? "仮登録の内容を更新しました。"
          : "カードを更新しました。学習状況と復習履歴は保持されています。";
      } else {
        if (!globalThis.crypto?.randomUUID) {
          throw new Error("このブラウザではカードIDを安全に作成できません。");
        }

        let addedCount = 0;
        for (let attempt = 0; attempt < 3 && addedCount === 0; attempt += 1) {
          addedCount = await store.importCards([
            {
              id: globalThis.crypto.randomUUID(),
              ...changes,
            },
          ]);
        }
        if (addedCount !== 1) {
          throw new Error("カードを登録できませんでした。もう一度お試しください。");
        }
        languageState.selected = detectCardLanguage(changes.foreign);
        session.needsReload = true;
        management.currentPage = 1;
        successMessage = saveAsDraft
          ? "仮登録しました。完成後に本登録すると学習へ追加されます。"
          : "カードを登録しました。次のセットから学習できます。";
      }

      resetCardForm();
      await loadManagedCards();
      setManageStatus(successMessage);
    } catch (error) {
      console.error(error);
      setManageStatus(
        error instanceof Error ? error.message : "カードを保存できませんでした。",
        true,
      );
    } finally {
      elements.saveCardButton.disabled = false;
      elements.saveDraftButton.disabled = false;
      elements.cancelEditButton.disabled = false;
    }
  });

  elements.cancelEditButton.addEventListener("click", () => {
    resetCardForm();
    setManageStatus("編集を取り消しました。");
  });

  elements.bulkImportForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    let pastedCards;
    try {
      pastedCards = parseBulkCards(elements.bulkInput.value);
    } catch (error) {
      setBulkStatus(
        error instanceof Error ? error.message : "貼り付けた内容を確認できませんでした。",
        true,
      );
      return;
    }

    if (pastedCards.length === 0) {
      setBulkStatus("登録するカードを貼り付けてください。", true);
      elements.bulkInput.focus();
      return;
    }
    if (!globalThis.crypto?.randomUUID) {
      setBulkStatus("このブラウザではカードIDを安全に作成できません。", true);
      return;
    }

    const cardsToImport = pastedCards.map((card) => ({
      id: globalThis.crypto.randomUUID(),
      ...card,
    }));
    const draftCount = cardsToImport.filter((card) => card.is_draft).length;

    elements.importBulkButton.disabled = true;
    setBulkStatus(`${cardsToImport.length}枚を保存しています…`);

    try {
      const addedCount = await store.importCards(cardsToImport);
      if (addedCount !== cardsToImport.length) {
        throw new Error("一部のカードを登録できませんでした。もう一度お試しください。");
      }

      management.currentPage = 1;
      elements.bulkInput.value = "";
      await loadManagedCards();
      setBulkStatus(
        draftCount > 0
          ? `${addedCount}枚を登録しました（うち仮登録${draftCount}枚）。`
          : `${addedCount}枚を登録しました。次のセットから学習できます。`,
      );
    } catch (error) {
      console.error(error);
      setBulkStatus(
        error instanceof Error ? error.message : "一括登録できませんでした。",
        true,
      );
    } finally {
      elements.importBulkButton.disabled = false;
    }
  });

  elements.copyAllCardsButton.addEventListener("click", async () => {
    elements.copyAllCardsButton.disabled = true;
    setCopyStatus("コピーするカードを準備しています…");

    try {
      const cards = await store.getAllCards();
      if (cards.length === 0) {
        setCopyStatus("コピーできるカードがありません。", true);
        return;
      }

      await copyTextToClipboard(formatBulkCards(cards));
      setCopyStatus(
        `${cards.length}枚をコピーしました。メモアプリを開いて貼り付けてください。`,
      );
    } catch (error) {
      console.error(error);
      setCopyStatus("コピーできませんでした。ブラウザの許可を確認してください。", true);
    } finally {
      elements.copyAllCardsButton.disabled = false;
    }
  });

  elements.cardSearchInput.addEventListener("input", () => {
    management.searchQuery = elements.cardSearchInput.value;
    management.currentPage = 1;
    renderManagedCards();
  });

  document.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest(".card-item-menu")) {
      return;
    }
    for (const openMenu of elements.cardList.querySelectorAll(
      ".card-item-menu[open]",
    )) {
      openMenu.open = false;
    }
  });

  elements.previousPageButton.addEventListener("click", () => {
    management.currentPage -= 1;
    renderManagedCards();
    elements.cardListTitle.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  elements.nextPageButton.addEventListener("click", () => {
    management.currentPage += 1;
    renderManagedCards();
    elements.cardListTitle.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  elements.cancelDeleteButton.addEventListener("click", () => {
    management.pendingDeleteId = null;
    elements.deleteDialog.close();
  });

  elements.deleteDialog.addEventListener("cancel", () => {
    management.pendingDeleteId = null;
  });

  elements.confirmDeleteButton.addEventListener("click", async () => {
    const cardId = management.pendingDeleteId;
    if (!cardId) {
      return;
    }

    elements.confirmDeleteButton.disabled = true;
    elements.cancelDeleteButton.disabled = true;
    elements.deleteDialogStatus.textContent = "削除しています…";

    try {
      await store.deleteCard(cardId);
      removeFromRetryList(cardId);
      removeUnstudiedCardFromActiveSet(cardId);
      if (management.editingCardId === cardId) {
        resetCardForm();
      }
      management.pendingDeleteId = null;
      elements.deleteDialog.close();
      await loadManagedCards();
      await refreshTodayStudyLists();
      setManageStatus("カードと対応する復習履歴を削除しました。");
    } catch (error) {
      console.error(error);
      elements.deleteDialogStatus.textContent =
        error instanceof Error ? error.message : "カードを削除できませんでした。";
    } finally {
      elements.confirmDeleteButton.disabled = false;
      elements.cancelDeleteButton.disabled = false;
    }
  });

  elements.appVersion.textContent = `v${globalThis.APP_VERSION ?? "-"}`;
  elements.settingsAppVersion.textContent = `v${globalThis.APP_VERSION ?? "-"}`;
  for (const link of elements.githubLinks) {
    link.href = APP_CONFIG.githubRepositoryUrl;
  }
  setupTimeBackground();
  setupBadge();
  setupPullToUpdate();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void refreshTodayStudyLists();
    }
  });
  void loadCustomWallpaper();
  void loadSoundSettings();
  void loadReviewTimeSettings();
  void checkForAppUpdate({ quiet: true });
  initialize();
}

// Node.jsで計算部分をテストするときは、画面処理を開始しません。
if (typeof document !== "undefined") {
  startBrowserApp();
}
