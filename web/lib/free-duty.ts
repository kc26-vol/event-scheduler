export function isFreeDuty(title: string): boolean {
  return title.normalize("NFKC").trim().toLowerCase() === "free";
}
