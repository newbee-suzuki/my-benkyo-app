import { store } from "./store.js";
import { setupBadge, updateBadge } from "./badge.js";
import { setupTimeBackground } from "./theme.js";

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const MAX_CARDS_PER_SET = 10;
const MAX_NEW_CARDS_PER_SET = 3;
const VALID_RATINGS = new Set([1, 3, 4, 5]);

// 「もう一度」を押したカードを、次のセットまで覚えておく一時リストです。
// ページを閉じると消えてよい情報なので、localStorageには保存しません。
const retryCards = new Map();

/**
 * 評価をもとに、カードの次回学習日をSM-2で計算します。
 * 保存処理は行わず、受け取ったcardも直接変更しません。
 * 3つ目の引数は自動確認用です。通常は省略し、その時点の日時を使います。
 */
export function scheduleNext(card, rating, now = new Date()) {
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
  const nextDue = new Date(
    currentTime.getTime() + nextInterval * DAY_IN_MILLISECONDS,
  ).toISOString();

  return {
    ...card,
    reps: nextReps,
    interval: nextInterval,
    ease: nextEase,
    due: nextDue,
  };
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
export async function buildStudySet() {
  const selectedCards = [];
  const selectedIds = new Set();

  // 1. 前のセットで「もう一度」だったカードを最優先にします。
  const retries = [...retryCards.values()];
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
    const dueCards = await store.getDueCards(MAX_CARDS_PER_SET);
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
    const newCards = await store.getNewCards(newCardLimit);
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
    appVersion: document.querySelector("#appVersion"),
    studyArea: document.querySelector("#studyArea"),
    studyControls: document.querySelector("#studyControls"),
    resultArea: document.querySelector("#resultArea"),
    manageArea: document.querySelector("#manageArea"),
    studyTabButton: document.querySelector("#studyTabButton"),
    manageTabButton: document.querySelector("#manageTabButton"),
    progress: document.querySelector("#progress"),
    foreignText: document.querySelector("#foreignText"),
    answerContent: document.querySelector("#answerContent"),
    japaneseText: document.querySelector("#japaneseText"),
    romanizationRow: document.querySelector("#romanizationRow"),
    romanizationText: document.querySelector("#romanizationText"),
    grammarRow: document.querySelector("#grammarRow"),
    grammarText: document.querySelector("#grammarText"),
    statusMessage: document.querySelector("#statusMessage"),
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
    saveCardButton: document.querySelector("#saveCardButton"),
    manageStatus: document.querySelector("#manageStatus"),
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
  };

  const session = {
    cards: [],
    currentIndex: 0,
    ratingCounts: { 1: 0, 3: 0, 4: 0, 5: 0 },
  };

  const management = {
    cards: [],
    editingCardId: null,
    pendingDeleteId: null,
    currentPage: 1,
  };

  function setStatus(message = "") {
    elements.statusMessage.textContent = message;
  }

  function setRatingButtonsDisabled(disabled) {
    for (const button of elements.ratingButtons) {
      button.disabled = disabled;
    }
  }

  function setActiveTab(tabName) {
    const studyIsActive = tabName === "study";
    elements.studyTabButton.classList.toggle("is-active", studyIsActive);
    elements.studyTabButton.setAttribute("aria-pressed", String(studyIsActive));
    elements.manageTabButton.classList.toggle("is-active", !studyIsActive);
    elements.manageTabButton.setAttribute("aria-pressed", String(!studyIsActive));
  }

  function setManageStatus(message = "", isError = false) {
    elements.manageStatus.textContent = message;
    elements.manageStatus.classList.toggle("is-error", isError);
  }

  function showStudyScreen() {
    elements.resultArea.hidden = true;
    elements.manageArea.hidden = true;
    elements.studyArea.hidden = false;
    elements.studyControls.hidden = false;
    setActiveTab("study");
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
    elements.resultArea.hidden = false;
    setActiveTab("study");
    elements.resultArea.focus?.();
    void updateBadge();
  }

  function resetCardForm() {
    management.editingCardId = null;
    elements.cardForm.reset();
    elements.cardFormPanel.open = false;
    elements.cardFormSummaryLabel.textContent = "新しいカードを登録";
    elements.formTitle.textContent = "新しいカード";
    elements.saveCardButton.textContent = "カードを登録";
    elements.cancelEditButton.hidden = true;
  }

  function startEditingCard(card) {
    management.editingCardId = card.id;
    elements.cardFormPanel.open = true;
    elements.cardFormSummaryLabel.textContent = "カードを編集";
    elements.formTitle.textContent = "カードを編集";
    elements.saveCardButton.textContent = "変更を保存";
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
    elements.deleteCardPreview.textContent = card.foreign;
    elements.deleteDialogStatus.textContent = "";
    elements.confirmDeleteButton.disabled = false;
    elements.deleteDialog.showModal();
  }

  function createCardItem(card) {
    const article = document.createElement("article");
    article.className = "card-item";

    const foreign = document.createElement("p");
    foreign.className = "card-item-foreign";
    foreign.textContent = card.foreign;

    const japanese = document.createElement("p");
    japanese.className = "card-item-japanese";
    japanese.textContent = card.japanese;

    article.append(foreign, japanese);

    if (card.romanization) {
      const romanization = document.createElement("p");
      romanization.className = "card-item-detail";
      romanization.textContent = `読み方: ${card.romanization}`;
      article.append(romanization);
    }

    if (card.grammar) {
      const grammar = document.createElement("p");
      grammar.className = "card-item-detail";
      grammar.textContent = `メモ: ${card.grammar}`;
      article.append(grammar);
    }

    const actions = document.createElement("div");
    actions.className = "card-item-actions";

    const editButton = document.createElement("button");
    editButton.className = "small-button";
    editButton.type = "button";
    editButton.textContent = "編集";
    editButton.addEventListener("click", () => startEditingCard(card));

    const deleteButton = document.createElement("button");
    deleteButton.className = "small-button is-danger";
    deleteButton.type = "button";
    deleteButton.textContent = "削除";
    deleteButton.addEventListener("click", () => openDeleteDialog(card));

    actions.append(editButton, deleteButton);
    article.append(actions);
    return article;
  }

  function renderManagedCards() {
    const page = paginateCards(management.cards, management.currentPage, 10);
    management.currentPage = page.currentPage;
    elements.cardCount.textContent = `${management.cards.length}枚`;
    elements.cardList.replaceChildren();

    if (management.cards.length === 0) {
      const emptyMessage = document.createElement("p");
      emptyMessage.className = "empty-list";
      emptyMessage.textContent = "登録済みカードはありません。";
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

  async function loadManagedCards() {
    management.cards = await store.getAllCards();
    renderManagedCards();
    elements.progress.textContent = `${management.cards.length}枚`;
  }

  async function showManagementScreen() {
    elements.studyArea.hidden = true;
    elements.resultArea.hidden = true;
    elements.studyControls.hidden = true;
    elements.manageArea.hidden = false;
    setActiveTab("manage");
    elements.progress.textContent = "読み込み中";

    try {
      await loadManagedCards();
      elements.manageArea.focus();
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
    elements.foreignText.textContent = card.foreign;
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
    elements.foreignText.textContent = "現在学習できるカードはありません";
    elements.answerContent.hidden = true;
    elements.showAnswerButton.hidden = true;
    elements.ratingControls.hidden = true;
    elements.studyControls.hidden = true;
    setStatus();
  }

  async function beginSet() {
    // 読み込みに失敗したとき前の結果画面を残せるよう、先に一時変数へ入れます。
    const nextCards = await buildStudySet();
    session.cards = nextCards;
    session.currentIndex = 0;
    session.ratingCounts = { 1: 0, 3: 0, 4: 0, 5: 0 };

    if (session.cards.length === 0) {
      showNoCards();
    } else {
      showStudyScreen();
      renderCurrentCard();
    }
  }

  async function initialize() {
    try {
      const response = await fetch("./cards.csv", { cache: "no-cache" });
      if (!response.ok) {
        throw new Error("cards.csvを読み込めませんでした。");
      }

      const importedCards = parseCsv(await response.text());
      await store.importCards(importedCards);
      await beginSet();
    } catch (error) {
      console.error(error);
      elements.progress.textContent = "読み込み失敗";
      elements.foreignText.textContent = "学習を開始できませんでした";
      elements.showAnswerButton.hidden = true;
      elements.studyControls.hidden = true;
      setStatus(error instanceof Error ? error.message : "予期しないエラーが起きました。");
    } finally {
      elements.studyArea.setAttribute("aria-busy", "false");
    }
  }

  elements.showAnswerButton.addEventListener("click", () => {
    elements.answerContent.hidden = false;
    elements.showAnswerButton.hidden = true;
    elements.ratingControls.hidden = false;
  });

  for (const button of elements.ratingButtons) {
    button.addEventListener("click", async () => {
      const card = session.cards[session.currentIndex];
      const rating = Number(button.dataset.rating);
      if (!card || !VALID_RATINGS.has(rating)) {
        return;
      }

      setRatingButtonsDisabled(true);
      setStatus("保存しています…");

      try {
        const updatedCard = scheduleNext(card, rating);
        await store.saveCard(updatedCard);
        await store.addReview({
          id: createReviewId(),
          card_id: card.id,
          rating,
          reviewed_at: new Date().toISOString(),
        });
        updateRetryList(updatedCard, rating);
        session.ratingCounts[rating] += 1;
        session.currentIndex += 1;
        renderCurrentCard();
      } catch (error) {
        console.error(error);
        setStatus(error instanceof Error ? error.message : "保存中にエラーが起きました。");
        setRatingButtonsDisabled(false);
      }
    });
  }

  elements.nextSetButton.addEventListener("click", async () => {
    elements.nextSetButton.disabled = true;
    elements.resultStatus.textContent = "次のカードを準備しています…";

    try {
      await beginSet();
    } catch (error) {
      console.error(error);
      elements.resultStatus.textContent =
        error instanceof Error ? error.message : "次のセットを開始できませんでした。";
      elements.nextSetButton.disabled = false;
    }
  });

  elements.studyTabButton.addEventListener("click", () => {
    showCurrentStudyState();
  });

  elements.manageTabButton.addEventListener("click", () => {
    showManagementScreen();
  });

  elements.cardForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const changes = {
      foreign: elements.foreignInput.value.trim(),
      japanese: elements.japaneseInput.value.trim(),
      romanization: elements.romanizationInput.value.trim(),
      grammar: elements.grammarInput.value.trim(),
    };

    if (changes.foreign === "" || changes.japanese === "") {
      setManageStatus("外国語と日本語訳は必ず入力してください。", true);
      (changes.foreign === "" ? elements.foreignInput : elements.japaneseInput).focus();
      return;
    }

    elements.saveCardButton.disabled = true;
    elements.cancelEditButton.disabled = true;
    setManageStatus("保存しています…");

    try {
      let successMessage;
      if (management.editingCardId) {
        const updatedCard = await store.updateCard(management.editingCardId, changes);
        updateActiveSetCard(updatedCard);
        successMessage = "カードを更新しました。学習状況と復習履歴は保持されています。";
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
        management.currentPage = 1;
        successMessage = "カードを登録しました。次のセットから学習できます。";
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
      elements.cancelEditButton.disabled = false;
    }
  });

  elements.cancelEditButton.addEventListener("click", () => {
    resetCardForm();
    setManageStatus("編集を取り消しました。");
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
  setupTimeBackground();
  setupBadge();
  initialize();
}

// Node.jsで計算部分をテストするときは、画面処理を開始しません。
if (typeof document !== "undefined") {
  startBrowserApp();
}

// Service Workerを登録し、一度開いた後はオフラインでも使えるようにします。
if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./service-worker.js").catch((error) => {
      console.error("オフライン機能を開始できませんでした。", error);
    });
  });
}
