// Only these fixed values may travel through the redirect and into the UI.
const messages = {
  "line-state":
    "LINE ログインの有効期限が切れたか、開始したブラウザと異なります。元のブラウザで LINE ボタンからやり直してください。",
  "line-denied":
    "LINE の認証がキャンセルされました。続けるには LINE ボタンを押して認証を許可してください。",
  "line-code":
    "LINE から認証コードが届きませんでした。LINE ボタンからやり直してください。",
  "line-session":
    "ログインの有効期限が切れたか、別のブラウザで開かれました。ログインし直して、プロフィール設定から連携してください。",
  "line-exchange":
    "LINE の認証コードを交換できませんでした。LINE ボタンからやり直し、繰り返す場合は管理者にご連絡ください。",
  "line-verification":
    "LINE で本人確認を完了できませんでした。LINE ボタンからやり直し、繰り返す場合は管理者にご連絡ください。",
  "line-conflict":
    "この LINE アカウントは連携できません。既に連携されているアカウントを確認してください。",
  "line-account":
    "この LINE アカウントではログインできません。メールアドレスでログインして、プロフィール設定で連携を確認してください。",
  "line-initialize":
    "ログイン時にイベントの準備に失敗しました。同じ LINE アカウントで再度ログインし、繰り返す場合は管理者にご連絡ください。",
  "line-internal":
    "サーバーで LINE ログインを完了できませんでした。しばらくしてやり直し、繰り返す場合は管理者にご連絡ください。",
  "github-state":
    "GitHub ログインを開始したブラウザで、もう一度お試しください。",
  "github-denied": "GitHub で認証がキャンセルされました。",
  "github-session":
    "ログインし直して、プロフィール設定から GitHub を連携してください。",
  "github-account":
    "この GitHub アカウントでログインするには、登録済みのメールでログインしてプロフィール設定から連携してください。",
  "github-conflict":
    "この GitHub アカウントを連携できません。既に連携されているアカウントを確認してください。",
  "github-provider":
    "GitHub での認証を完了できませんでした。もう一度お試しください。",
  provider: "アカウント認証を完了できませんでした。もう一度お試しください。",
};
export type LineReason = Extract<keyof typeof messages, `line-${string}`>;
export type GithubReason = Extract<keyof typeof messages, `github-${string}`>;
export function knownReason(value: unknown): keyof typeof messages | undefined {
  return typeof value === "string" && Object.hasOwn(messages, value)
    ? (value as keyof typeof messages)
    : undefined;
}
export function recoveryMessage(reason?: keyof typeof messages) {
  return reason ? messages[reason] : "";
}
