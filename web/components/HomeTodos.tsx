import type { ReactNode } from "react";
import type { Staff } from "@/lib/types";
import styles from "./DashboardHome.module.css";

type HomeTask = {
  title: string;
  href?: string;
  done: boolean;
  detail?: string;
};

export function HomeTaskList({
  tasks,
  unavailable,
}: {
  tasks: HomeTask[];
  unavailable?: string;
}) {
  return (
    <ul className="shift-task-list">
      {tasks.map(({ href, title, detail, done }) => {
        const content = (
          <>
            <span className="shift-task-check" aria-hidden="true">
              {done && !unavailable && "✓"}
            </span>
            <span className="shift-task-title">
              {title}
              {detail && <small>{detail}</small>}
            </span>
            <span className="shift-task-state">
              {unavailable ?? (done ? "登録済み" : "未登録")}
            </span>
            {href && <span className="shift-task-arrow" aria-hidden="true" />}
          </>
        );
        return (
          <li key={href ?? title}>
            {href ? (
              <a href={href} data-done={done}>
                {content}
              </a>
            ) : (
              <div className={styles.unavailable}>{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function HomeTodos({
  member,
  preview,
  children,
}: {
  member?: Pick<Staff, "bio" | "photo">;
  preview: boolean;
  children: ReactNode;
}) {
  const editable = !!member && !preview;
  return (
    <section className={styles.todoCard} aria-labelledby="home-todos">
      <h2 id="home-todos" className={styles.todoTitle}>
        TODO一覧
      </h2>
      <section
        className={styles.taskGroup}
        aria-labelledby="home-profile-tasks"
      >
        <h3 id="home-profile-tasks">プロフィール設定</h3>
        <HomeTaskList
          unavailable={
            editable ? undefined : preview ? "プレビュー対象外" : "紐付け待ち"
          }
          tasks={[
            {
              title: "自己紹介",
              done: editable && !!member.bio?.trim(),
              href: editable ? "/profile#member-bio" : undefined,
            },
            {
              title: "プロフィール画像",
              done: editable && !!member.photo?.trim(),
              href: editable ? "/profile#member-photo" : undefined,
            },
          ]}
        />
        {!editable && !preview && (
          <p className={styles.profileNote}>
            名簿との紐付け後に登録できます。{" "}
            <a href="/profile#member-profile-heading">プロフィール設定を開く</a>
          </p>
        )}
      </section>
      {children}
    </section>
  );
}
