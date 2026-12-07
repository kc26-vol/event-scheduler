import assert from "node:assert/strict";
import test from "node:test";
import { formatLoginCode, loginEmail } from "../lib/login-email";

const link = "https://scheduler.example.test/login#token=mail-fixture";

test("plain text and HTML lead with the same copyable code for returning to the installed app", () => {
  const { subject, text, html } = loginEmail(link, "00340120");
  assert.doesNotMatch(subject, /0034|0120|mail-fixture/);
  assert.equal(formatLoginCode("00000000"), "0000 0000");
  assert.equal(text.split("\n\n")[1], "0034 0120");
  assert.match(html, />0034 0120<\/p>/);
  for (const body of [text, html]) {
    assert.match(body, /ホーム画面のアプリに戻り、このコードを入力/);
    assert.match(body, /20分/);
    assert.match(body, /1回だけ/);
    assert.ok(body.indexOf("0034 0120") < body.indexOf(link));
  }
  assert.ok(text.split("\n").includes(link));
  assert.ok(
    html.includes('<a href="' + link + '">ブラウザーでログインする</a>'),
  );
  assert.doesNotMatch(html, /<(?:img|script|link)\b/i);
});

test("HTML escapes the link value while plain text retains the exact URL", () => {
  const special = link + "&label=\"<example>'";
  const { text, html } = loginEmail(special, "03847216");
  assert.ok(text.split("\n").includes(special));
  assert.ok(html.includes(link + "&amp;label=&quot;&lt;example&gt;&#39;"));
  assert.ok(!html.includes(special));
});

test("only an eight-digit ASCII code is rendered", () => {
  for (const invalid of [
    "1234567",
    "123456789",
    "１２３４５６７８",
    "<b>12345",
  ]) {
    assert.throws(() => loginEmail(link, invalid), /Invalid login code format/);
  }
});
