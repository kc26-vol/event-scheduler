"use client";

import { useEffect } from "react";

const todoAnchors = new Set([
  "#home-todos",
  "#home-profile-tasks",
  "#shift-preference-summary",
]);

export function useTodoAnchors(path: string, ready: boolean) {
  useEffect(() => {
    if (path !== "/" && path !== "/todos") return;
    function followAnchor() {
      const { hash, search } = window.location;
      if (!todoAnchors.has(hash)) return;
      if (path === "/") {
        window.location.replace("/todos" + search + hash);
      } else if (ready) {
        document.getElementById(hash.slice(1))?.scrollIntoView();
      }
    }
    followAnchor();
    window.addEventListener("hashchange", followAnchor);
    return () => window.removeEventListener("hashchange", followAnchor);
  }, [path, ready]);
}
