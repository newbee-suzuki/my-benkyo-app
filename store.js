import { detectCardLanguage, withDetectedLanguage } from "./language.js";

// ブラウザ内に保存するときの名前です。
// ほかのWebアプリのデータと区別しやすいように app: を付けています。
const STORAGE_KEYS = {
  cards: "app:cards",
  reviews: "app:reviews",
  deletedCardIds: "app:deleted_card_ids",
  soundEnabled: "app:sound_enabled",
  soundVolume: "app:sound_volume",
  reviewTimeEnabled: "app:review_time_enabled",
  reviewTime: "app:review_time",
};

const DEFAULT_SOUND_SETTINGS = Object.freeze({
  enabled: true,
  volume: 30,
});
const DEFAULT_REVIEW_TIME_SETTINGS = Object.freeze({
  enabled: false,
  time: "09:00",
});
const WALLPAPER_DATABASE_NAME = "kotoba-cards-media";
const WALLPAPER_DATABASE_VERSION = 1;
const WALLPAPER_OBJECT_STORE = "settings";
const CUSTOM_WALLPAPER_KEY = "custom-wallpaper";
const MAX_CUSTOM_WALLPAPER_SIZE = 4 * 1024 * 1024;

function openWallpaperDatabase() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in globalThis)) {
      reject(new Error("このブラウザでは写真を保存できません。"));
      return;
    }

    const request = globalThis.indexedDB.open(
      WALLPAPER_DATABASE_NAME,
      WALLPAPER_DATABASE_VERSION,
    );
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(WALLPAPER_OBJECT_STORE)) {
        database.createObjectStore(WALLPAPER_OBJECT_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("壁紙の保存領域を開けませんでした。"));
  });
}

async function readCustomWallpaper() {
  const database = await openWallpaperDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(WALLPAPER_OBJECT_STORE, "readonly");
    const request = transaction.objectStore(WALLPAPER_OBJECT_STORE).get(
      CUSTOM_WALLPAPER_KEY,
    );
    request.onsuccess = () => {
      resolve(request.result instanceof Blob ? request.result : null);
    };
    request.onerror = () => reject(new Error("保存した壁紙を読み込めませんでした。"));
    transaction.oncomplete = () => database.close();
    transaction.onabort = () => database.close();
  });
}

async function writeCustomWallpaper(imageBlob) {
  if (
    !(imageBlob instanceof Blob) ||
    !imageBlob.type.startsWith("image/") ||
    imageBlob.size > MAX_CUSTOM_WALLPAPER_SIZE
  ) {
    throw new Error("壁紙として保存できる画像ではありません。別の写真を選んでください。");
  }

  const database = await openWallpaperDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(WALLPAPER_OBJECT_STORE, "readwrite");
    transaction.objectStore(WALLPAPER_OBJECT_STORE).put(
      imageBlob,
      CUSTOM_WALLPAPER_KEY,
    );
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(new Error("写真を壁紙として保存できませんでした。"));
    };
    transaction.onabort = transaction.onerror;
  });
}

async function removeCustomWallpaper() {
  const database = await openWallpaperDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(WALLPAPER_OBJECT_STORE, "readwrite");
    transaction.objectStore(WALLPAPER_OBJECT_STORE).delete(CUSTOM_WALLPAPER_KEY);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(new Error("壁紙を既定に戻せませんでした。"));
    };
    transaction.onabort = transaction.onerror;
  });
}

function isValidTime(value) {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function readList(key) {
  try {
    const savedText = localStorage.getItem(key);
    if (savedText === null) {
      return [];
    }

    const parsed = JSON.parse(savedText);
    if (!Array.isArray(parsed)) {
      throw new Error("保存データの形が正しくありません。");
    }

    return parsed;
  } catch (error) {
    console.error(`保存データを読み込めませんでした (${key})`, error);
    throw new Error("学習データを読み込めませんでした。ブラウザの保存設定を確認してください。");
  }
}

function writeList(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error(`保存データを書き込めませんでした (${key})`, error);
    throw new Error("学習データを保存できませんでした。ブラウザの空き容量や保存設定を確認してください。");
  }
}

// カード削除では複数の保存データを更新するため、失敗時は可能な範囲で元へ戻します。
function writeLists(entries) {
  const originals = new Map();

  try {
    for (const [key] of entries) {
      originals.set(key, localStorage.getItem(key));
    }
    for (const [key, value] of entries) {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch (error) {
    for (const [key, savedText] of originals) {
      try {
        if (savedText === null) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, savedText);
        }
      } catch (rollbackError) {
        console.error(`保存データを元に戻せませんでした (${key})`, rollbackError);
      }
    }

    console.error("カードの削除内容を保存できませんでした。", error);
    throw new Error("カードを削除できませんでした。ブラウザの保存設定を確認してください。");
  }
}

function normalizeLimit(limit) {
  const number = Number(limit);
  if (!Number.isFinite(number) || number <= 0) {
    return 0;
  }

  return Math.floor(number);
}

function copy(value) {
  return { ...value };
}

function matchesLanguage(card, language) {
  return !language || detectCardLanguage(card?.foreign) === language;
}

function readSoundSettings() {
  try {
    const savedEnabled = localStorage.getItem(STORAGE_KEYS.soundEnabled);
    const savedVolumeText = localStorage.getItem(STORAGE_KEYS.soundVolume);
    const savedVolume = Number(savedVolumeText);
    return {
      enabled:
        savedEnabled === "true"
          ? true
          : savedEnabled === "false"
            ? false
            : DEFAULT_SOUND_SETTINGS.enabled,
      volume: savedVolumeText !== null && Number.isFinite(savedVolume)
        ? Math.min(100, Math.max(0, Math.round(savedVolume)))
        : DEFAULT_SOUND_SETTINGS.volume,
    };
  } catch (error) {
    console.error("操作音の設定を読み込めませんでした。", error);
    throw new Error("操作音の設定を読み込めませんでした。");
  }
}

function writeSoundSettings(settings) {
  const keys = [STORAGE_KEYS.soundEnabled, STORAGE_KEYS.soundVolume];
  const originals = new Map();

  try {
    for (const key of keys) {
      originals.set(key, localStorage.getItem(key));
    }
    localStorage.setItem(STORAGE_KEYS.soundEnabled, String(settings.enabled));
    localStorage.setItem(STORAGE_KEYS.soundVolume, String(settings.volume));
  } catch (error) {
    for (const [key, savedValue] of originals) {
      try {
        if (savedValue === null) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, savedValue);
        }
      } catch {
        // 設定の復元に失敗しても、カードや学習履歴には触れません。
      }
    }
    console.error("操作音の設定を保存できませんでした。", error);
    throw new Error("操作音の設定を保存できませんでした。");
  }
}

function readReviewTimeSettings() {
  try {
    const savedEnabled = localStorage.getItem(STORAGE_KEYS.reviewTimeEnabled);
    const savedTime = localStorage.getItem(STORAGE_KEYS.reviewTime);
    return {
      enabled:
        savedEnabled === "true"
          ? true
          : savedEnabled === "false"
            ? false
            : DEFAULT_REVIEW_TIME_SETTINGS.enabled,
      time: isValidTime(savedTime) ? savedTime : DEFAULT_REVIEW_TIME_SETTINGS.time,
    };
  } catch (error) {
    console.error("復習時刻の設定を読み込めませんでした。", error);
    throw new Error("復習時刻の設定を読み込めませんでした。");
  }
}

function writeReviewTimeSettings(settings) {
  const keys = [STORAGE_KEYS.reviewTimeEnabled, STORAGE_KEYS.reviewTime];
  const originals = new Map();

  try {
    for (const key of keys) {
      originals.set(key, localStorage.getItem(key));
    }
    localStorage.setItem(STORAGE_KEYS.reviewTimeEnabled, String(settings.enabled));
    localStorage.setItem(STORAGE_KEYS.reviewTime, settings.time);
  } catch (error) {
    for (const [key, savedValue] of originals) {
      try {
        if (savedValue === null) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, savedValue);
        }
      } catch {
        // 復元に失敗しても、カードと復習履歴には触れません。
      }
    }
    console.error("復習時刻の設定を保存できませんでした。", error);
    throw new Error("復習時刻の設定を保存できませんでした。");
  }
}

export const localStorageStore = {
  // 写真はlocalStorageでは容量が足りないため、同じ端末内のIndexedDBへ保存します。
  // 画面側は保存方式を意識せず、この保存層の関数だけを使用します。
  async getCustomWallpaper() {
    return readCustomWallpaper();
  },

  async saveCustomWallpaper(imageBlob) {
    await writeCustomWallpaper(imageBlob);
  },

  async deleteCustomWallpaper() {
    await removeCustomWallpaper();
  },

  async getReviewTimeSettings() {
    return readReviewTimeSettings();
  },

  async saveReviewTimeSettings(changes) {
    if (!changes || typeof changes !== "object") {
      throw new Error("復習時刻の設定が正しくありません。");
    }

    const current = readReviewTimeSettings();
    const next = {
      enabled:
        typeof changes.enabled === "boolean" ? changes.enabled : current.enabled,
      time: changes.time === undefined ? current.time : changes.time,
    };
    if (!isValidTime(next.time)) {
      throw new Error("復習時刻を正しく入力してください。");
    }

    writeReviewTimeSettings(next);
    return { ...next };
  },

  // 画面側でlocalStorageを直接扱わないよう、操作音の設定も保存層にまとめます。
  async getSoundSettings() {
    return readSoundSettings();
  },

  async saveSoundSettings(changes) {
    if (!changes || typeof changes !== "object") {
      throw new Error("操作音の設定が正しくありません。");
    }

    const current = readSoundSettings();
    const next = {
      enabled:
        typeof changes.enabled === "boolean" ? changes.enabled : current.enabled,
      volume:
        changes.volume === undefined
          ? current.volume
          : Math.min(100, Math.max(0, Math.round(Number(changes.volume)))),
    };
    if (!Number.isFinite(next.volume)) {
      throw new Error("音量は0〜100の範囲で設定してください。");
    }

    writeSoundSettings(next);
    return { ...next };
  },

  // 期限が来ている「復習カード」だけを数えます。
  // 将来のsupabaseStoreにも、同じ名前・同じ数値の戻り値で実装します。
  async countDueCards() {
    const cards = readList(STORAGE_KEYS.cards);
    const reviews = readList(STORAGE_KEYS.reviews);
    const reviewedCardIds = new Set(reviews.map((review) => review.card_id));
    const now = Date.now();

    return cards.filter(
      (card) =>
        card.is_draft !== true &&
        reviewedCardIds.has(card.id) &&
        Date.parse(card.due) <= now,
    ).length;
  },

  // 端末の現地日付で「今日」、「もう一度」を選んだカードを新しい順で返します。
  // 同じカードを複数回間違えても、一覧には1枚だけ表示します。
  async getTodayMistakeCards(language = null, now = new Date()) {
    const currentTime = now instanceof Date ? new Date(now) : new Date(now);
    if (Number.isNaN(currentTime.getTime())) {
      throw new Error("今日の間違いを確認できませんでした。日時が正しくありません。");
    }
    const dayStart = new Date(currentTime);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    const latestMistakeByCardId = new Map();
    for (const review of readList(STORAGE_KEYS.reviews)) {
      const reviewedAt = Date.parse(review.reviewed_at);
      if (
        Number(review.rating) === 1 &&
        reviewedAt >= dayStart.getTime() &&
        reviewedAt < dayEnd.getTime()
      ) {
        const previous = latestMistakeByCardId.get(review.card_id);
        if (!previous || reviewedAt > previous) {
          latestMistakeByCardId.set(review.card_id, reviewedAt);
        }
      }
    }

    return readList(STORAGE_KEYS.cards)
      .filter(
        (card) =>
          latestMistakeByCardId.has(card.id) && matchesLanguage(card, language),
      )
      .map((card) => ({
        ...withDetectedLanguage(card),
        last_mistaken_at: new Date(latestMistakeByCardId.get(card.id)).toISOString(),
      }))
      .sort(
        (a, b) =>
          Date.parse(b.last_mistaken_at) - Date.parse(a.last_mistaken_at),
      );
  },

  // 端末の現地日付で、今日評価したカードを最後に学習した順で返します。
  // 同じカードを複数回学習した場合は、最後の評価だけを一覧表示に使います。
  async getTodayStudiedCards(language = null, now = new Date()) {
    const currentTime = now instanceof Date ? new Date(now) : new Date(now);
    if (Number.isNaN(currentTime.getTime())) {
      throw new Error("今日の学習を確認できませんでした。日時が正しくありません。");
    }
    const dayStart = new Date(currentTime);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    const latestReviewByCardId = new Map();
    for (const review of readList(STORAGE_KEYS.reviews)) {
      const reviewedAt = Date.parse(review.reviewed_at);
      if (reviewedAt < dayStart.getTime() || reviewedAt >= dayEnd.getTime()) {
        continue;
      }
      const previous = latestReviewByCardId.get(review.card_id);
      if (!previous || reviewedAt > previous.reviewedAt) {
        latestReviewByCardId.set(review.card_id, {
          reviewedAt,
          rating: Number(review.rating),
        });
      }
    }

    return readList(STORAGE_KEYS.cards)
      .filter(
        (card) =>
          latestReviewByCardId.has(card.id) && matchesLanguage(card, language),
      )
      .map((card) => {
        const latestReview = latestReviewByCardId.get(card.id);
        return {
          ...withDetectedLanguage(card),
          last_reviewed_at: new Date(latestReview.reviewedAt).toISOString(),
          last_rating: latestReview.rating,
        };
      })
      .sort(
        (a, b) =>
          Date.parse(b.last_reviewed_at) - Date.parse(a.last_reviewed_at),
      );
  },

  // 選択中の言語について、これまでの学習回数と直近の日別回数を返します。
  // 将来のsupabaseStoreでも、同じ名前・同じ戻り値の形で実装します。
  async getLearningStats(language = null, now = new Date(), days = 7) {
    const currentTime = now instanceof Date ? new Date(now) : new Date(now);
    const requestedDays = Math.floor(Number(days));
    if (Number.isNaN(currentTime.getTime())) {
      throw new Error("学習状況を確認できませんでした。日時が正しくありません。");
    }
    if (!Number.isFinite(requestedDays) || requestedDays < 1 || requestedDays > 31) {
      throw new Error("学習状況を表示する日数が正しくありません。");
    }

    const cards = readList(STORAGE_KEYS.cards).filter((card) =>
      matchesLanguage(card, language),
    );
    const cardIds = new Set(cards.map((card) => card.id));
    const reviews = readList(STORAGE_KEYS.reviews)
      .map((review) => ({
        ...review,
        reviewedAt: Date.parse(review.reviewed_at),
      }))
      .filter(
        (review) =>
          cardIds.has(review.card_id) && Number.isFinite(review.reviewedAt),
      );

    const daily = [];
    for (let offset = requestedDays - 1; offset >= 0; offset -= 1) {
      const dayStart = new Date(currentTime);
      dayStart.setHours(0, 0, 0, 0);
      dayStart.setDate(dayStart.getDate() - offset);
      const dayEnd = new Date(dayStart);
      dayEnd.setDate(dayEnd.getDate() + 1);
      const count = reviews.filter(
        (review) =>
          review.reviewedAt >= dayStart.getTime() &&
          review.reviewedAt < dayEnd.getTime(),
      ).length;
      daily.push({
        date: [
          dayStart.getFullYear(),
          String(dayStart.getMonth() + 1).padStart(2, "0"),
          String(dayStart.getDate()).padStart(2, "0"),
        ].join("-"),
        label: `${dayStart.getMonth() + 1}/${dayStart.getDate()}`,
        count,
      });
    }

    return {
      totalReviews: reviews.length,
      studiedCards: new Set(reviews.map((review) => review.card_id)).size,
      todayReviews: daily.at(-1)?.count ?? 0,
      daily,
    };
  },

  // 管理画面に表示するため、登録済みカードを新しい順で返します。
  async getAllCards() {
    return readList(STORAGE_KEYS.cards)
      .sort((a, b) => {
        const createdDifference = Date.parse(b.created_at) - Date.parse(a.created_at);
        return createdDifference || a.id.localeCompare(b.id);
      })
      .map(withDetectedLanguage);
  },

  // 復習履歴があり、復習期限を迎えたカードだけを返します。
  async getDueCards(limit, language = null) {
    const cards = readList(STORAGE_KEYS.cards);
    const reviews = readList(STORAGE_KEYS.reviews);
    const reviewedCardIds = new Set(reviews.map((review) => review.card_id));
    const now = Date.now();

    return cards
      .filter(
        (card) =>
          card.is_draft !== true &&
          matchesLanguage(card, language) &&
          reviewedCardIds.has(card.id) &&
          Date.parse(card.due) <= now,
      )
      .sort((a, b) => {
        const dueDifference = Date.parse(a.due) - Date.parse(b.due);
        return dueDifference || a.id.localeCompare(b.id);
      })
      .slice(0, normalizeLimit(limit))
      .map(withDetectedLanguage);
  },

  // 復習履歴が一度もないカードだけを返します。
  async getNewCards(limit, language = null) {
    const cards = readList(STORAGE_KEYS.cards);
    const reviews = readList(STORAGE_KEYS.reviews);
    const reviewedCardIds = new Set(reviews.map((review) => review.card_id));

    return cards
      .filter(
        (card) =>
          card.is_draft !== true &&
          matchesLanguage(card, language) &&
          !reviewedCardIds.has(card.id),
      )
      .sort((a, b) => {
        const createdDifference = Date.parse(a.created_at) - Date.parse(b.created_at);
        return createdDifference || a.id.localeCompare(b.id);
      })
      .slice(0, normalizeLimit(limit))
      .map(withDetectedLanguage);
  },

  // 期限に関係なく復習するとき、本登録済みカードを期限が近い順で返します。
  // 将来のsupabaseStoreにも、同じ名前・同じ配列の戻り値で実装します。
  async getReviewCards(limit, language = null) {
    return readList(STORAGE_KEYS.cards)
      .filter(
        (card) => card.is_draft !== true && matchesLanguage(card, language),
      )
      .sort((a, b) => {
        const dueDifference = Date.parse(a.due) - Date.parse(b.due);
        return dueDifference || a.id.localeCompare(b.id);
      })
      .slice(0, normalizeLimit(limit))
      .map(withDetectedLanguage);
  },

  // 学習後のカードを、同じidのカードと置き換えて保存します。
  async saveCard(card) {
    if (!card || typeof card.id !== "string" || card.id === "") {
      throw new Error("カードを保存できませんでした。カードのidが正しくありません。");
    }

    const cards = readList(STORAGE_KEYS.cards);
    const index = cards.findIndex((savedCard) => savedCard.id === card.id);
    if (index === -1) {
      throw new Error(`カード「${card.id}」が見つからないため保存できませんでした。`);
    }

    cards[index] = {
      ...copy(card),
      language: detectCardLanguage(card.foreign),
    };
    writeList(STORAGE_KEYS.cards, cards);
  },

  // 教材内容だけを変更し、SM-2の値と登録日時はそのまま残します。
  async updateCard(id, changes) {
    if (typeof id !== "string" || id === "" || !changes || typeof changes !== "object") {
      throw new Error("カードを更新できませんでした。入力内容が正しくありません。");
    }

    const cards = readList(STORAGE_KEYS.cards);
    const index = cards.findIndex((card) => card.id === id);
    if (index === -1) {
      throw new Error("更新するカードが見つかりませんでした。");
    }

    const previousCard = cards[index];
    const updatedContent = {
      foreign:
        typeof changes.foreign === "string" ? changes.foreign.trim() : previousCard.foreign,
      japanese:
        typeof changes.japanese === "string" ? changes.japanese.trim() : previousCard.japanese,
      romanization:
        typeof changes.romanization === "string"
          ? changes.romanization.trim()
          : previousCard.romanization,
      grammar:
        typeof changes.grammar === "string" ? changes.grammar.trim() : previousCard.grammar,
      is_draft:
        typeof changes.is_draft === "boolean"
          ? changes.is_draft
          : previousCard.is_draft === true,
    };

    const hasAnyContent = [
      updatedContent.foreign,
      updatedContent.japanese,
      updatedContent.romanization,
      updatedContent.grammar,
    ].some((value) => value !== "");

    if (updatedContent.is_draft && !hasAnyContent) {
      throw new Error("仮登録する内容を1つ以上入力してください。");
    }
    if (
      !updatedContent.is_draft &&
      (updatedContent.foreign === "" || updatedContent.japanese === "")
    ) {
      throw new Error("外国語と日本語訳は必ず入力してください。");
    }

    cards[index] = {
      ...previousCard,
      ...updatedContent,
      language: detectCardLanguage(updatedContent.foreign),
    };
    writeList(STORAGE_KEYS.cards, cards);
    return copy(cards[index]);
  },

  // カード、対応する復習履歴、CSVからの再登録を防ぐ削除済みIDをまとめて保存します。
  async deleteCard(id) {
    if (typeof id !== "string" || id === "") {
      throw new Error("削除するカードのidが正しくありません。");
    }

    const cards = readList(STORAGE_KEYS.cards);
    if (!cards.some((card) => card.id === id)) {
      throw new Error("削除するカードが見つかりませんでした。");
    }

    const reviews = readList(STORAGE_KEYS.reviews);
    const deletedCardIds = readList(STORAGE_KEYS.deletedCardIds);
    const nextDeletedCardIds = deletedCardIds.includes(id)
      ? deletedCardIds
      : [...deletedCardIds, id];

    writeLists([
      [STORAGE_KEYS.cards, cards.filter((card) => card.id !== id)],
      [STORAGE_KEYS.reviews, reviews.filter((review) => review.card_id !== id)],
      [STORAGE_KEYS.deletedCardIds, nextDeletedCardIds],
    ]);
  },

  // 全カードと復習履歴を削除し、CSV由来のカードが次回起動時に戻らないようにします。
  async deleteAllCards() {
    const cards = readList(STORAGE_KEYS.cards);
    const deletedCardIds = readList(STORAGE_KEYS.deletedCardIds);
    const allDeletedIds = [...new Set([...deletedCardIds, ...cards.map((card) => card.id)])];

    writeLists([
      [STORAGE_KEYS.cards, []],
      [STORAGE_KEYS.reviews, []],
      [STORAGE_KEYS.deletedCardIds, allDeletedIds],
    ]);
    return cards.length;
  },

  // 教材内容と登録日時を残し、全カードを「まだ学習していない状態」へ戻します。
  async resetAllLearningProgress() {
    const cards = readList(STORAGE_KEYS.cards);
    const resetAt = new Date().toISOString();
    const resetCards = cards.map((card) => ({
      ...card,
      reps: 0,
      interval: 0,
      ease: 2.5,
      due: resetAt,
    }));

    writeLists([
      [STORAGE_KEYS.cards, resetCards],
      [STORAGE_KEYS.reviews, []],
    ]);
    return resetCards.length;
  },

  // 評価ボタンを押した記録を1件追加します。
  async addReview(log) {
    if (!log || typeof log.id !== "string" || typeof log.card_id !== "string") {
      throw new Error("復習履歴を保存できませんでした。履歴の内容が正しくありません。");
    }

    const reviews = readList(STORAGE_KEYS.reviews);
    reviews.push(copy(log));
    writeList(STORAGE_KEYS.reviews, reviews);
  },

  // CSVから読み込んだカードのうち、まだないidだけを初期状態で追加します。
  async importCards(importedCards) {
    if (!Array.isArray(importedCards)) {
      throw new Error("カードを取り込めませんでした。CSVの内容が正しくありません。");
    }

    const cards = readList(STORAGE_KEYS.cards);
    const deletedCardIds = new Set(readList(STORAGE_KEYS.deletedCardIds));
    const registeredIds = new Set(cards.map((card) => card.id));
    const importedAt = new Date().toISOString();
    let addedCount = 0;

    for (const card of importedCards) {
      if (
        !card ||
        typeof card.id !== "string" ||
        card.id === "" ||
        registeredIds.has(card.id) ||
        deletedCardIds.has(card.id)
      ) {
        continue;
      }

      cards.push({
        id: card.id,
        foreign: card.foreign ?? "",
        japanese: card.japanese ?? "",
        romanization: card.romanization ?? "",
        grammar: card.grammar ?? "",
        language: detectCardLanguage(card.foreign),
        is_draft: card.is_draft === true,
        reps: 0,
        interval: 0,
        ease: 2.5,
        due: importedAt,
        created_at: importedAt,
      });
      registeredIds.add(card.id);
      addedCount += 1;
    }

    // 追加がないときは書き込まず、既存の学習状況をそのまま残します。
    if (addedCount > 0) {
      writeList(STORAGE_KEYS.cards, cards);
    }

    return addedCount;
  },
};

// 保存先の切り替え箇所（現在はlocalStorageだけを使用します）
// 将来の保存先選択と接続設定の読み書きも、このファイル内に実装します。
// app.jsから接続情報を扱ったり、保存先の変更時にデータを自動削除したりしません。
export const store = localStorageStore;
