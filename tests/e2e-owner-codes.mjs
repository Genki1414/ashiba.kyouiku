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

/* ── コード発行（無償。docs/125）── 事業者・講座・枚数を選んで出す。送る中身と、出たコードの出方 */
let freeSent = null;
const freeState = {
  companies: [{ id: "co1", name: "試験建設" }, { id: "co9", name: "東北三上機材株式会社" }],
  courses: [{ id: "ashiba", short: "足場", name: "足場の組立て等の業務に係る特別教育" }, { id: "shokucho", short: "職長", name: "職長・安全衛生責任者教育" }],
  issued: [],
};
await page.route("**/api/owner/free-codes", (route) => {
  if (route.request().method() === "POST") {
    freeSent = JSON.parse(route.request().postData() ?? "{}");
    freeState.issued.unshift({ id: "f1", companyId: "co1", company: "試験建設", courseId: "shokucho", course: "職長", seats: 2, note: "お詫び", at: "2026-12-26T01:00:00Z",
      codes: [{ code: "AAAA2222BBBB", usedBy: null, usedAt: null, expiresAt: null }, { code: "CCCC3333DDDD", usedBy: null, usedAt: null, expiresAt: null }] });
    return route.fulfill(json({ ok: true, orderId: "f1", company: "試験建設", course: "職長", seats: 2, codes: ["AAAA2222BBBB", "CCCC3333DDDD"] }));
  }
  return route.fulfill(json({ ok: true, ...freeState }));
});
const tabs = page.getByTestId("owner-tab");
const tn = await tabs.count();
let hit = false;
for (let i = 0; i < tn; i++) if ((await tabs.nth(i).innerText()).includes("コード発行")) { await tabs.nth(i).click(); hit = true; break; }
check(hit, "本部に「コード発行」の札がある");
await page.getByTestId("free-go").waitFor({ timeout: 8000 });
check(await page.getByTestId("free-go").isDisabled(), "事業者と講座を選ぶまで押せない");
await page.getByTestId("free-company").selectOption("co1");
await page.getByTestId("free-course").selectOption("shokucho");
await page.getByTestId("free-seats").fill("2");
await page.getByTestId("free-note").fill("お詫び");
check(!(await page.getByTestId("free-go").isDisabled()), "選べば押せる");
await page.getByTestId("free-go").click();
await page.getByTestId("ask-done-yes").waitFor({ timeout: 4000 });
const fask = await page.getByTestId("ask-done").innerText();
check(/試験建設/.test(fask) && /職長/.test(fask) && /2枚/.test(fask) && /名簿に入ります/.test(fask), `札に会社・講座・枚数・名簿に入ること（${fask.replace(/\s+/g, " ")}）`);
await page.getByTestId("ask-done-yes").click();
await page.getByTestId("ask-done-close").waitFor({ timeout: 8000 });
await page.getByTestId("ask-done-close").click();
check(freeSent?.companyId === "co1" && freeSent?.courseId === "shokucho" && freeSent?.seats === 2 && freeSent?.note === "お詫び", `送った中身（${JSON.stringify(freeSent)}）`);
await page.getByTestId("free-fresh").waitFor({ timeout: 8000 });
const fresh = await page.getByTestId("free-fresh").innerText();
check(/AAAA-2222-BBBB/.test(fresh) && /CCCC-3333-DDDD/.test(fresh), "出したコードが上に並ぶ");
await page.getByTestId("free-copy-all").click();
await page.waitForTimeout(200);
const fclip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
check(fclip === "AAAA-2222-BBBB\nCCCC-3333-DDDD", `まとめてコピー（${JSON.stringify(fclip)}）`);
check((await page.getByTestId("free-issued-row").count()) === 1, "これまでに出した一覧に載る");
await page.screenshot({ path: `${SC}/owner-codes-03-free.png` });
console.log("OK: コード発行（無償）");

await browser.close();
if (ng) { console.error(`NG ${ng}件`); process.exit(1); }
console.log("ALL OK: 本部の受講コード");
