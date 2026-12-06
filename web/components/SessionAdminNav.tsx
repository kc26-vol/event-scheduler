import styles from "./SessionAdminNav.module.css";

import { sessionAdminPages } from "./WorkspaceShell";

export function SessionAdminNav({ path }: { path: string }) {
  return (
    <nav className={styles.nav} aria-label="セッション・シフト枠管理">
      {sessionAdminPages.map(([href, label]) => (
        <a
          href={"/admin" + href}
          key={href}
          aria-current={path === href ? "page" : undefined}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}
