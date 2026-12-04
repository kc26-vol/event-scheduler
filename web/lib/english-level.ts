import type { EnglishAnswer, EnglishLevel } from "./types";

export function isEnglishLevel(value: unknown): value is EnglishLevel {
  return value === "none" || value === "conversational" || value === "business";
}

export function englishAnswer(staff: {
  english_ok?: unknown;
  english_level?: unknown;
}): EnglishAnswer {
  if (isEnglishLevel(staff.english_level)) return staff.english_level;
  return staff.english_ok ? "ungraded" : null;
}
