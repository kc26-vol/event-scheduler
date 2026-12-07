export function formatLoginCode(code: string): string {
  if (!/^[0-9]{8}$/.test(code)) throw new Error("Invalid login code format");
  return code.slice(0, 4) + " " + code.slice(4);
}

export function loginEmail(link: string, code: string) {
  const subject = "イベントスタッフ用ログインコード";
  const grouped = formatLoginCode(code);
  const instructions =
    "ホーム画面のアプリに戻り、このコードを入力してください。";
  const validity =
    "有効期限は20分です。コードとリンクのどちらかを使って、1回だけログインできます。";
  const unexpected = "心当たりがない場合は、このメールを破棄してください。";
  const href = link
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

  const text = [
    "ログインコード",
    grouped,
    instructions,
    validity,
    "ブラウザーでログインする場合はこちらのリンクを開いてください。\n" + link,
    unexpected,
  ].join("\n\n");

  const html = `<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>${subject}</title></head>
<body style="font-family:sans-serif;line-height:1.6">
  <div style="max-width:32em;margin:0 auto;padding:16px">
    <h1 style="font-size:20px;margin:0">ログインコード</h1>
    <p dir="ltr" style="font-family:monospace;font-size:32px;font-weight:bold;white-space:nowrap;margin:8px 0 16px">${grouped}</p>
    <p>${instructions}</p>
    <p>${validity}</p>
    <p><a href="${href}">ブラウザーでログインする</a></p>
    <p style="font-size:14px">${unexpected}</p>
  </div>
</body>
</html>`;

  return { subject, text, html };
}
