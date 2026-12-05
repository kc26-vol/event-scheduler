/** The default category for new sessions and shift frames. */
export const GENERAL_CATEGORY = "general";
export const builtinSessionRoleSetting = "builtin_session_role_categories";

/** Matches migrations/0007_builtin_categories.sql; always registered. */
export const BUILTIN_CATEGORIES = [
  { key: GENERAL_CATEGORY, label: "一般" },
  { key: "tech", label: "技術" },
  { key: "workshop", label: "ワークショップ" },
  { key: "keynote", label: "基調講演" },
  { key: "lt", label: "LT" },
  { key: "panel", label: "パネルディスカッション" },
] as const;

const builtinKeys: ReadonlySet<string> = new Set(
  BUILTIN_CATEGORIES.map((c) => c.key),
);
export const isBuiltinCategory = (key: unknown) =>
  typeof key === "string" && builtinKeys.has(key);

/** SQL matching keys that are not built in, for "is this event still empty" checks. */
export const notBuiltinCategorySql =
  "key NOT IN (" + BUILTIN_CATEGORIES.map((c) => `'${c.key}'`).join(",") + ")";

/** Re-adds any built-in category missing after a restore. */
export function ensureBuiltinCategories(db: D1Database) {
  return BUILTIN_CATEGORIES.map(({ key, label }) =>
    db
      .prepare(
        `INSERT INTO categories(key,label,color,"order") SELECT ?,?,'#607d8b',0
         WHERE NOT EXISTS(SELECT 1 FROM categories WHERE key=?)`,
      )
      .bind(key, label, key),
  );
}
