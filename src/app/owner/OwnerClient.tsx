"use client";

import { useCallback, useEffect, useState } from "react";
import { findCourse } from "@/content/courses";
import Link from "next/link";
import { Loading } from "@/components/Loading";
import { Btn } from "@/components/ui/Btn";
import { overdue, yen } from "@/lib/pricing";
import { LedgerClient } from "./LedgerClient";
import { RetentionClient } from "./RetentionClient";
import { TrainingClient } from "./TrainingClient";
import { IssueClient } from "./IssueClient";
import { AskDone, type Ask, type RunResult } from "@/components/AskDone";
import { CatalogClient } from "./CatalogClient";
import { CouponClient } from "./CouponClient";
import { LineClient } from "./LineClient";
import { MembersClient } from "./MembersClient";
import { CopyBtn } from "@/components/ui/CopyBtn";
import { showSeatCode } from "@/training/joinCode";
import { FreeCodesClient } from "./FreeCodesClient";

/* 本部の画面。二つある。

   ① 申込みと入金 … 売った先の注文を見て、請求書払いの入金を確認する
   ② 事業者と記録 … 事業者の一覧と、受講記録の元帳（辞めた人もふくむ）
   ③ 実務　　　　 … 実務トレーニング（第2章から先）の利用権
   ④ 保存期間　　 … 3年を過ぎた記録の、個人の部分を消す
   ⑤ 発行申請　　 … 学科を見終わった人に、討議の候補日を返す

   ②が要るのは、特別教育を行っているのがこの仕組みだから。
   受講の記録は3年保存する決まりで、受講した人が辞めても、
   会社が使うのをやめても、こちら側に残らないと示せない。

   受講する会社の教育担当者とは別。
   誰が本部かは環境変数 OWNER_EMAILS で決めてある。 */

type Order = {
  id: string;
  company: string;
  company_id: string;
  /* 個人の注文か。買った人の名前が company に入る */
  solo?: boolean;
  buyerEmail?: string | null;
  kind?: string;
  /** 1回の申込みの中身。講座ごとに1件（0029） */
  items?: { courseId: string | null; kind: string | null; seats: number; amount: number }[];
  seats: number;
  amount: number;
  method: "card" | "invoice" | "ticket";
  status: "pending" | "paid" | "cancelled";
  due_date: string | null;
  paid_at: string | null;
  /** 請求書を送った日。送っていなければ null（0030） */
  invoiced_at?: string | null;
  bill_to: string | null;
  note: string | null;
  created_at: string;
  seatsIssued: number;
  seatsUsed: number;
  /** 受講コードの文字（入金済みの会社の注文だけ。docs/124）。本部がコピーして配る */
  codes?: { code: string; orderId: string; courseId: string; usedBy: string | null; usedAt: string | null; expiresAt: string | null }[];
};

/** 明細に出す講座の短い名前。引けなければ広い言い方にする
    （消えた講座の古い注文に、嘘の名前を出さない） */
const shortName = (courseId: string | null, kind: string | null) => {
  if ((kind ?? "seat") === "training") return "実務トレーニング";
  return findCourse(courseId)?.short ?? "教育";
};

const day = (s: string | null) => {
  if (!s) return "";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
};

export function OwnerClient({ membership = false }: { membership?: boolean }) {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [ng, setNg] = useState("");
  const [hint, setHint] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<"orders" | "free" | "issue" | "ledger" | "train" | "keep" | "catalog" | "coupon" | "line" | "members">("orders");
  /* 請求書に載せる登録番号。書くときに毎回どこかから探すことになるので、
     入金待ちの並びのすぐ上に出しておく */
  const [invoiceNo, setInvoiceNo] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/owner/orders", { cache: "no-store" });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        setNg(j.reason ?? "画面を表示できません。");
        /* 直し方が分かるように、環境変数の名前も出す */
        setHint(j.email ? "Vercel → Settings → Environment Variables → OWNER_EMAILS" : "");
        return;
      }
      setOrders(j.orders ?? []);
      setInvoiceNo(j.invoiceNo ?? "");
      setNg("");
    } catch {
      setNg("接続できません。");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const post = async (body: unknown) => {
    setNote("");
    const res = await fetch("/api/owner/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) setNote(j.reason ?? "処理できませんでした。");
    return !!j.ok;
  };

  /* 確かめる→やる→終わった（2026-09-10）。入金の確認は受講コードを出す。
     取り消しは戻せない。どちらも押した瞬間に効かせない */
  const [ask, setAsk] = useState<Ask | null>(null);
  const askOrder = (o: Order, action: "cancel" | "paid") =>
    setAsk(action === "paid"
      ? {
          title: "入金を確認しましたか",
          body: (
            <>
              <div className="text-txt">{o.company}　{yen(o.amount)}</div>
              <div className="mt-2">受講コードが {o.seats}枚出て、担当者にお知らせが届きます。振込を確かめてから押してください。</div>
            </>
          ),
          yes: "入金を確認した",
          done: "受講コードを出しました",
          doneBody: "担当者にお知らせが届きました。",
          run: async () => {
            setBusy(o.id);
            try { const ok = await post({ action: "paid", orderId: o.id }); if (ok) await load(); return ok; }
            finally { setBusy(null); }
          },
        }
      : {
          title: "この申込みを取り消しますか",
          body: (
            <>
              <div className="text-txt">{o.company}　{yen(o.amount)}</div>
              <div className="mt-2">請求書は無効になります。戻せません。</div>
            </>
          ),
          yes: "取り消す",
          danger: true,
          done: "取り消しました",
          run: async () => {
            setBusy(o.id);
            try { const ok = await post({ action: "cancel", orderId: o.id }); if (ok) await load(); return ok; }
            finally { setBusy(null); }
          },
        });

  /* 受講コードを1枚追加で出す（docs/124）。入金済みの会社の注文だけ。請求は変えない */
  const askAddSeat = (o: Order) =>
    setAsk({
      title: "受講コードを1枚追加で出しますか",
      body: (
        <>
          <div className="text-txt">{o.company}　いま {o.seatsIssued}枚（買った枚数 {o.seats}）</div>
          <div className="mt-2">請求書の額と枚数は変わりません。本部の判断で足す1枚です。出したコードはこの画面からコピーして渡せます。</div>
        </>
      ),
      yes: "1枚出す",
      done: "受講コードを出しました",
      run: async (): Promise<RunResult> => {
        setBusy(o.id);
        try {
          const res = await fetch("/api/owner/orders", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "add_seat", orderId: o.id }),
          });
          const j = await res.json().catch(() => ({}));
          if (!res.ok || !j.ok) { setNote(j.reason ?? "出せませんでした。"); return false; }
          await load();
          return { done: "受講コードを出しました", doneBody: `${showSeatCode(j.code ?? "")} を足しました。下の一覧からコピーして渡してください。` };
        } finally {
          setBusy(null);
        }
      },
    });

  if (ng) {
    return (
      <main className="px-5 py-8">
        <div className="tape -mx-5 mb-6" />
        <Link href="/" className="backlink text-[13px] text-dim no-underline">← ホーム</Link>
        <h1 className="mt-2 text-[18px] font-black">運営管理</h1>
        <p className="mt-3 text-[13px] leading-relaxed text-dim" data-testid="owner-ng">{ng}</p>
        {hint && (
          <p className="mt-3 rounded-lg border border-line bg-panel px-3.5 py-3 font-mono text-[11.5px] leading-relaxed text-dim2">
            {hint}
          </p>
        )}
      </main>
    );
  }
  /* 読み終わるまで真っ暗にしない。押したのに何も出ないと、
     同じ待ち時間でもずっと遅く感じる */
  if (!orders) return <Loading title="運営管理" back="/" rows={4} />;

  const waiting = orders.filter((o) => o.status === "pending" && o.method === "invoice");
  const sold = orders.filter((o) => o.status === "paid");
  /* 売上は現金のぶんだけ。チケット払い（0040）は月額の会費で先に入っているので、
     ここに足すと二重に数える */
  const yenSum = sold.filter((o) => o.method !== "ticket").reduce((s, o) => s + o.amount, 0);

  return (
    <main className="px-5 py-8 pb-12">
      <div className="tape -mx-5 mb-6" />
      <Link href="/" className="backlink text-[13px] text-dim no-underline">← ホーム</Link>
      <h1 className="mt-2 text-[18px] font-black">運営管理</h1>

      {/* 申込みと入金／事業者と記録 */}
      <div className="mt-3 flex flex-wrap gap-2" data-testid="owner-tabs">
        {([
          ["orders", "申込みと入金"],
          /* 無償の受講コードを出す（docs/125） */
          ["free", "コード発行"],
          ["issue", "発行申請"],
          ["ledger", "事業者と記録"],
          ["train", "実務トレーニング"],
          ["coupon", "クーポンと広告費"],
          ["line", "LINE"],
          ["keep", "保存期間"],
          ["catalog", "特別教育の目録"],
          /* 会員制度（0040）。MEMBERSHIP_ENABLED の店だけ出す（owner/page.tsx が渡す） */
          ...(membership ? ([["members", "会員と報酬"]] as const) : []),
        ] as const).map(([k, t]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`rounded-lg border px-2.5 py-1.5 text-[12px] ${
              tab === k ? "border-yel bg-[#1A1F14] text-yel" : "border-line text-dim2"
            }`}
            data-testid="owner-tab"
          >
            {t}
          </button>
        ))}
      </div>

      {note && <div className="mt-3 text-[12px] text-red">{note}</div>}

      {tab === "issue" && <div className="mt-4"><IssueClient /></div>}
      {tab === "ledger" && <LedgerClient onNote={setNote} />}
      {tab === "train" && <TrainingClient onNote={setNote} />}
      {tab === "keep" && <RetentionClient onNote={setNote} />}
      {tab === "catalog" && <CatalogClient />}
      {tab === "coupon" && <CouponClient onNote={setNote} />}
      {tab === "line" && <LineClient onNote={setNote} />}
      {tab === "members" && membership && <MembersClient onNote={setNote} />}
      {tab === "free" && <FreeCodesClient onNote={setNote} />}

      {tab === "orders" && (
      <>
      <div className="mt-4 grid grid-cols-3 gap-2" data-testid="owner-totals">
        {[
          { t: "入金待ち", v: String(waiting.length), y: waiting.length > 0 },
          { t: "入金済み", v: String(sold.length), y: false },
          { t: "売上（税込）", v: yen(yenSum), y: false },
        ].map((x) => (
          <div key={x.t} className="rounded-xl border border-line bg-panel px-2 py-3 text-center">
            <div className="text-[10.5px] text-dim">{x.t}</div>
            <div className={`text-[15px] font-black ${x.y ? "text-yel" : ""}`}>{x.v}</div>
          </div>
        ))}
      </div>

      {/* 請求書を書くときに要るもの。無ければ何も出さない（免税事業者） */}
      {invoiceNo && (
        <div className="mt-3 rounded-lg border border-line bg-panel px-3 py-2 text-[11.5px] text-dim2"
          data-testid="owner-invoice-no">
          請求書に載せる登録番号　<span className="font-mono text-txt">{invoiceNo}</span>
        </div>
      )}

      {!orders.length && (
        <p className="mt-6 text-[13px] leading-relaxed text-dim">申込みはまだありません。</p>
      )}

      <div className="mt-5 grid gap-3">
        {orders.map((o) => (
          <div key={o.id} className="rounded-xl border border-line bg-panel p-4" data-testid="owner-order">
            <div className="flex items-baseline gap-2">
              <div className="min-w-0 flex-1 truncate text-[14.5px] font-black">
                {o.company}
                {o.solo && (
                  <span className="ml-1.5 rounded border border-cyan px-1 py-0.5 text-[10px] text-cyan">
                    個人
                  </span>
                )}
                {/* 本部が無償で出した注文（docs/125）。0円で請求書は無い */}
                {o.amount === 0 && o.status === "paid" && (
                  <span className="ml-1.5 rounded border border-grn px-1 py-0.5 text-[10px] text-grn" data-testid="owner-free-badge">
                    無償
                  </span>
                )}
              </div>
              <span
                className={`rounded border px-1.5 py-0.5 text-[10.5px] ${
                  o.status === "paid"
                    ? "border-grn text-grn"
                    : o.status === "cancelled"
                      ? "border-line text-dim2"
                      : "border-yel text-yel"
                }`}
              >
                {o.status === "paid" ? "入金済み" : o.status === "cancelled" ? "取消" : "入金待ち"}
              </span>
            </div>
            <div className="mt-1 text-[12.5px]">
              {o.kind === "training"
                ? "実務トレーニング"
                : `${(o.items?.length ?? 1) > 1 ? `${o.items!.length}講座 ` : ""}${o.seats}名`}
              　{yen(o.amount)}　
              <span className="text-dim">{o.method === "card" ? "カード" : o.method === "ticket" ? "チケット" : "請求書"}</span>
            </div>
            {/* 講座ごとの明細。**1回の申込みは1枚のカード**にしたので（0029）、
                中身はここで出す。出さないと、何を売ったのか分からない */}
            {(o.items?.length ?? 0) > 1 && (
              <div className="mt-1 grid gap-0.5 text-[11.5px] text-dim" data-testid="owner-items">
                {o.items!.map((it, i) => (
                  <div key={`${it.courseId ?? it.kind}-${i}`} className="flex justify-between gap-2">
                    <span className="min-w-0 truncate">
                      {shortName(it.courseId, it.kind)}　{it.seats}名
                    </span>
                    <span className="shrink-0">{yen(it.amount)}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-0.5 text-[11.5px] text-dim2">
              {day(o.created_at)} 申込
              {o.due_date && o.status === "pending" ? `　支払期限 ${day(o.due_date)}` : ""}
              {/* ── 期限を過ぎた申込み（げんきさん 2026-09-11）──
                  「支払い確認が取れなければ受講不可」。
                  決めたからには、**過ぎたことが分からないと動けない。**
                  一覧の中で埋もれないように、その場で赤く出す。
                  消したり取り消したりは自動でやらない。
                  振込が行き違っていることがあるので、見てから決める */}
              {o.status === "pending" && overdue(o.due_date) ? (
                <span className="ml-1 rounded border border-red px-1 py-0.5 text-[10.5px] text-red"
                      data-testid="order-overdue">
                  期限超過
                </span>
              ) : null}
              {o.paid_at ? `　${day(o.paid_at)} 入金` : ""}
              <br />
              受講コード {o.seatsIssued}枚（使用 {o.seatsUsed}）
              {o.bill_to ? <><br />請求先 {o.bill_to}</> : null}
              {o.note ? <><br />連絡 {o.note}</> : null}
            </div>

            {/* 請求書。開いて印刷するか PDF にして送る。

                **送ったかどうかを、札の字と色で出す。**前は「請求書を出す」と
                しか書いておらず、送ったのかどうかが画面から分からなかった
                （げんきさん 2026-09-09）。送った日は買った側にも効く
                （送るまで、ホームに「請求書が届いています」が出ない）。 */}
            {o.method === "ticket" ? (
              /* チケット払いは請求書が無い（会費で先に払っている） */
              <div className="mt-2 text-[11.5px] text-dim2" data-testid="owner-ticket-paid">
                法人会員のチケットで支払い済み。請求書はありません。
              </div>
            ) : o.amount === 0 && o.status === "paid" ? (
              /* 無償（本部発行）。0円の請求書を開かせない */
              <div className="mt-2 text-[11.5px] text-dim2" data-testid="owner-free-paid">
                本部が無償で出した受講コードです。請求書はありません。
              </div>
            ) : (
            <Link
              href={`/owner/invoice/${o.id}`}
              className={`mt-2 block rounded-lg border p-2 text-center text-[11.5px] no-underline ${
                o.invoiced_at ? "border-grn text-grn" : "border-yel text-yel"
              }`}
              data-testid="owner-invoice"
            >
              {o.invoiced_at
                ? `請求書を送信済み（${day(o.invoiced_at)}）　もう一度開く`
                : "請求書を発行する（未送信）"}
            </Link>
            )}

            {/* ── 受講コードの文字（docs/124）──
                お客様の従業員が各自で登録していると担当者の「配る」が使えず、
                1人に1つコードを渡すしかない。本部がここからコピーして LINE で送れる。
                使用済みは線を引いて、誰が使ったかを出す（「使われている」の問い合わせに答えられる） */}
            {o.status === "paid" && !o.solo && o.kind !== "training" && (() => {
              const codes = o.codes ?? [];
              const free = codes.filter((c) => !c.usedAt);
              const used = codes.filter((c) => c.usedAt);
              return (
                <details className="group mt-2 rounded-lg border border-line bg-bg" data-testid="owner-codes">
                  <summary className="flex cursor-pointer list-none items-baseline gap-2 px-3 py-2 text-[12px] font-black" data-testid="owner-codes-open">
                    <span className="inline-block text-[10px] text-yel transition-transform group-open:rotate-90" aria-hidden>▶</span>
                    受講コード
                    <span className="ml-auto text-[11px] font-normal">
                      <span className="font-black text-yel">未使用 {free.length}</span>
                      <span className="text-dim2">　／　使用済み {used.length}</span>
                    </span>
                  </summary>
                  <div className="px-3 pb-3">
                    <p className="text-[11px] leading-relaxed text-dim2">
                      1人に1つ。未使用をコピーして渡してください。同じコードを2人に送らない。
                    </p>
                    {free.length > 1 && (
                      <div className="mt-2">
                        <CopyBtn text={free.map((c) => showSeatCode(c.code)).join("\n")} label={`未使用 ${free.length}枚をまとめてコピー`} testId="owner-codes-copy-all" />
                      </div>
                    )}
                    <div className="mt-2 grid gap-1.5">
                      {codes.map((c) => (
                        <div
                          key={c.code}
                          className={`flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2 ${c.usedAt ? "border-line bg-panel" : "border-yel bg-[#1A1F14]"}`}
                          data-testid="owner-code"
                        >
                          <div className="min-w-0 flex-1">
                            <div className={`font-mono text-[14px] font-black tracking-[2px] ${c.usedAt ? "text-dim2 line-through" : "text-yel"}`}>
                              {showSeatCode(c.code)}
                            </div>
                            <div className="text-[10.5px] text-dim2">
                              {(o.items?.length ?? 1) > 1 ? `${shortName(c.courseId, "seat")}　` : ""}
                              {c.usedAt ? `${c.usedBy ?? "受講者"} が ${day(c.usedAt)} に使用` : c.expiresAt ? `期限 ${day(c.expiresAt)}` : "未使用"}
                            </div>
                          </div>
                          {!c.usedAt && <CopyBtn text={showSeatCode(c.code)} label="コピー" className="shrink-0" testId="owner-code-copy" />}
                        </div>
                      ))}
                      {!codes.length && <div className="text-[11.5px] text-dim2">受講コードがまだありません。</div>}
                    </div>
                    <button
                      onClick={() => askAddSeat(o)}
                      disabled={busy === o.id}
                      className="mt-2 w-full rounded-lg border border-line p-2 text-[11.5px] text-dim"
                      data-testid="owner-add-seat"
                    >
                      {busy === o.id ? "…" : "受講コードを1枚追加で出す（請求は変えない）"}
                    </button>
                  </div>
                </details>
              );
            })()}

            {o.status === "pending" && (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  className="rounded-lg border border-line p-2 text-[12px] text-dim"
                  data-testid="owner-cancel"
                  onClick={() => askOrder(o, "cancel")}
                >
                  取り消す
                </button>
                {o.method === "invoice" ? (
                  <Btn
                    tone="y"
                    dis={busy === o.id}
                    testid="owner-paid"
                    onClick={() => askOrder(o, "paid")}
                  >
                    {busy === o.id ? "…" : "入金を確認"}
                  </Btn>
                ) : (
                  <div className="rounded-lg border border-line p-2 text-center text-[11.5px] text-dim2">
                    カードの入金は自動
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* 無償利用の切り替えは「事業者と記録」へ移した。
          注文のある事業者しか出せず、まだ買っていない先を
          無償利用に立てられなかったため */}
      </>
      )}
      <AskDone ask={ask} onClose={() => setAsk(null)} />
    </main>
  );
}
