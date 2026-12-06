export const LANGUAGE_DEFINITIONS = Object.freeze([
  { code: "ko", label: "韓国語" },
  { code: "latin", label: "英語など" },
  { code: "ja", label: "日本語" },
  { code: "han", label: "中国語・漢字" },
  { code: "ru", label: "ロシア語など" },
  { code: "ar", label: "アラビア語" },
  { code: "hi", label: "ヒンディー語" },
  { code: "th", label: "タイ語" },
  { code: "el", label: "ギリシャ語" },
  { code: "other", label: "その他" },
]);

const LANGUAGE_BY_CODE = new Map(
  LANGUAGE_DEFINITIONS.map((language) => [language.code, language]),
);

// 外部サービスへ送信せず、外国語欄に含まれる文字の種類から判定します。
export function detectCardLanguage(value) {
  const text = String(value ?? "").normalize("NFKC");

  if (/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u.test(text)) return "ko";
  if (/[\u3040-\u30ff\u31f0-\u31ff]/u.test(text)) return "ja";
  if (/\p{Script=Han}/u.test(text)) return "han";
  if (/\p{Script=Cyrillic}/u.test(text)) return "ru";
  if (/\p{Script=Arabic}/u.test(text)) return "ar";
  if (/\p{Script=Devanagari}/u.test(text)) return "hi";
  if (/\p{Script=Thai}/u.test(text)) return "th";
  if (/\p{Script=Greek}/u.test(text)) return "el";
  if (/\p{Script=Latin}/u.test(text)) return "latin";
  return "other";
}

export function getLanguageLabel(code) {
  return LANGUAGE_BY_CODE.get(code)?.label ?? LANGUAGE_BY_CODE.get("other").label;
}

export function withDetectedLanguage(card) {
  return {
    ...card,
    language: detectCardLanguage(card?.foreign),
  };
}
