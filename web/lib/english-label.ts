import type { EnglishAnswer } from "./types";

const labels = {
  none: ["対応不可", "不可"],
  conversational: ["日常会話レベル", "日常会話"],
  business: ["ビジネスレベル", "ビジネス"],
  ungraded: ["対応可（レベル未登録）", "可"],
} satisfies Record<Exclude<EnglishAnswer, null>, [string, string]>;

export function englishLabel(answer: EnglishAnswer, compact = false): string {
  return answer === null ? "未回答" : labels[answer][compact ? 1 : 0];
}
