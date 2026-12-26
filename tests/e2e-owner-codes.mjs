/* 本部の注文カードに受講コードの文字を出す（docs/124）。
   口の返事を差し替えて、画面の出し分けと送る中身を見る。
   実行: npm run dev -- -p 3100 のあと node tests/e2e-owner-codes.mjs */
import { chromium } from "playwright-core";
const BASE = "http://localhost:3100";
const SC = process.env.SC ?? ".";
let ng = 0;
const check = (c, m) => { if (!c) { console.error("NG:", m); ng++; } };
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
const page = await ctx.newPage();
page.on("pageerror", (e) => { console.error("NG: pageerror", e.message); ng++; });
const dismiss = async () => {
  const b = page.getByTestId("update-close");
  await b.waitFor({ timeout: 1500 }).catch(() => {});
  if (await b.count()) { await b.click(); await page.waitForTimeout(150); }
};

const paid = {
  id: "o1", groupId: "g1", company_id: "co1", user_id: null, company: "試験建設", buyerEmail: null, solo: false, kind: "seat",
  method: "invoice", status: "paid", due_date: null, paid_at: "2026-12-20T01:00:00Z", invoiced_at: "2026-12-18T01:00:00Z",
  bill_to: null, bill_addr: null, note: null, created_at: "2026-12-18T00:00:00Z",
  items: [{ courseId: "shokucho", kind: "seat", seats: 3, unitPrice: 7000, amount: 23100, seatsIssued: 3, seatsUsed: 1 }],
  seats: 3, amount: 23100, seatsIssued: 3, seatsUsed: 1,
  codes: [
    { code: "WXYZ2345ABCD", orderId: "o1", status: "paid", courseId: "shokucho", usedBy: null, usedAt: null, expiresAt: "2027-12-20T00:00:00Z", certified: false },
    { code: "BCDF2345GHJK", orderId: "o1", status: "paid", courseId: "shokucho", usedBy: null, usedAt: null, expiresAt: "2027-12-20T00:00:00Z", certified: false },
    { code: "MNPQ6789RSTU", orderId: "o1", status: "paid", courseId: "shokucho", usedBy: "試験 太郎", usedAt: "2026-12-25T02:00:00Z", expiresAt: "2027-12-20T00:00:00Z", certified: false },
  ],
};
const pending = { ...paid, id: "o2", groupId: "g2", status: "pending", paid_at: null, codes: [], seatsIssued: 0, seatsUsed: 0, due_date: "2026-12-30" };
let sent = [];
await page.route("**/api/owner/orders", (route) => {
  if (route.request().method() === "POST") {
    sent.push(JSON.parse(route.request().postData() ?? "{}"));
    paid.codes.push({ code: "VWXY2345Z6A7", orderId: "o1", status: "paid", courseId: "shokucho", usedBy: null, usedAt: null, expiresAt: "2027-12-26T00:00:00Z", certified: false });
    paid.seatsIssued = 4;
    return route.fulfill(json({ ok: true, code: "VWXY2345Z6A7" }));
  }
  return route.fulfill(json({ ok: true, owner: "o@x.jp", invoiceNo: "", companies: [], orders: [paid, pending] }));
});

await page.goto(`${BASE}/owner`);
await dismiss();
await page.getByTestId("owner-tabs").waitFor({ timeout: 8000 });
const cards = page.getByTestId("owner-order");
check((await cards.count()) === 2, "注文が2枚");
/* 入金済みの会社の注文にだけコードの札 */
check((await page.getByTestId("owner-codes").count()) === 1, "入金済みの注文にだけ受講コードの札が出る（入金待ちには出ない）");
const sum = await page.getByTestId("owner-codes-open").innerText();
check(/未使用 2/.test(sum) && /使用済み 1/.test(sum), `未使用と使用済みの数（${sum.replace(/\s+/g, " ")}）`);
await page.getByTestId("owner-codes-open").click();
await page.getByTestId("owner-code").first().waitFor({ timeout: 4000 });
const rows = page.getByTestId("owner-code");
check((await rows.count()) === 3, "コードが3枚並ぶ");
const first = (await rows.nth(0).innerText()).replace(/\s+/g, " ");
check(/WXYZ-2345-ABCD/.test(first) && /期限/.test(first), `未使用は4桁区切りで期限つき（${first}）`);
const last = (await rows.nth(2).innerText()).replace(/\s+/g, " ");
check(/試験 太郎 が 2026\/12\/25 に使用/.test(last), `使用済みは誰がいつ使ったかが出る（${last}）`);
check((await rows.nth(2).getByTestId("owner-code-copy").count()) === 0, "使用済みにはコピーの札が無い");
check((await page.getByTestId("owner-code-copy").count()) === 2, "未使用2枚にコピーの札");
/* まとめてコピー：未使用だけ、1行に1つ */
await page.getByTestId("owner-codes-copy-all").click();
await page.waitForTimeout(200);
const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
check(clip === "WXYZ-2345-ABCD\nBCDF-2345-GHJK", `まとめてコピーは未使用だけ・1行に1つ（${JSON.stringify(clip)}）`);
await page.screenshot({ path: `${SC}/owner-codes-01.png` });

/* 1枚追加で出す → 確かめる札 → add_seat を送る → 一覧が増える */
await page.getByTestId("owner-add-seat").click();
await page.getByTestId("ask-done-yes").waitFor({ timeout: 4000 });
const ask = await page.getByTestId("ask-done").innerText();
check(/請求書の額と枚数は変わりません/.test(ask) && /いま 3枚/.test(ask), `札に請求は変えないこと・いまの枚数（${ask.replace(/\s+/g, " ")}）`);
await page.getByTestId("ask-done-yes").click();
await page.getByTestId("ask-done-close").waitFor({ timeout: 8000 });
check(/VWXY-2345-Z6A7/.test(await page.getByTestId("ask-done").innerText()), "出したコードが札に出る");
await page.getByTestId("ask-done-close").click();
check(sent.some((b) => b.action === "add_seat" && b.orderId === "o1"), `add_seat を送る（${JSON.stringify(sent)}）`);
await page.getByTestId("owner-codes-open").click().catch(() => {});
await page.waitForTimeout(300);
check((await page.getByTestId("owner-code").count()) === 4, "読み直して4枚になる");
await page.screenshot({ path: `${SC}/owner-codes-02.png` });

await browser.close();
if (ng) { console.error(`NG ${ng}件`); process.exit(1); }
console.log("ALL OK: 本部の受講コード");
