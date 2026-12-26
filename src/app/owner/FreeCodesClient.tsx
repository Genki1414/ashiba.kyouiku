"use client";

import { useCallback, useEffect, useState } from "react";
import { Btn } from "@/components/ui/Btn";
import { CopyBtn } from "@/components/ui/CopyBtn";
import { AskDone, type Ask, type RunResult } from "@/components/AskDone";
import { showSeatCode } from "@/training/joinCode";

/* 本部の「コード発行」（docs/125）。お金を取らずに受講コードを出す。

   事業者と講座と枚数を選んで出す。出たコードはその場でコピーして渡せる。
   **使った人はその事業者の名簿に入る**ので、どの会社を選ぶかを先に決めてもらう。 */

type Code = { code: string; usedBy: string | null; usedAt: string | null; expiresAt: string | null };
type Issued = { id: string; companyId: string; company: string; courseId: string; course: string; seats: number; note: string; at: string; codes: Code[] };
type Loaded = {
  companies: { id: string; name: string }[];
  courses: { id: string; short: string; name: string }[];
  issued: Issued[];
};

const day = (s: string | null) => {
  if (!s) return "";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
};

export function FreeCodesClient({ onNote }: { onNote: (s: string) => void }) {
  const [st, setSt] = useState<Loaded | null>(null);
  const [ng, setNg] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [q, setQ] = useState("");
  const [courseId, setCourseId] = useState("");
  const [seats, setSeats] = useState(1);
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  /* 出したばかりのコード。閉じるまで上に出す（渡し忘れない） */
  const [fresh, setFresh] = useState<{ company: string; course: string; codes: string[] } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/owner/free-codes", { cache: "no-store" });
      const j = await res.json();
      if (!res.ok || !j.ok) { setNg(j.reason ?? "画面を表示できません。"); return; }
      setSt({
        companies: Array.isArray(j.companies) ? j.companies : [],
        courses: Array.isArray(j.courses) ? j.courses : [],
        issued: Array.isArray(j.issued) ? j.issued : [],
      });
      setNg("");
    } catch {
      setNg("接続できません。");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (ng) return <p className="mt-4 text-[13px] leading-relaxed text-red" data-testid="free-ng">{ng}</p>;
  if (!st) return <div className="mt-4 text-[12px] text-dim">読み込み中…</div>;

  const company = st.companies.find((c) => c.id === companyId) ?? null;
  const course = st.courses.find((c) => c.id === courseId) ?? null;
  const companies = q.trim() ? st.companies.filter((c) => c.name.includes(q.trim())) : st.companies;

  const issue = async (): Promise<RunResult> => {
    setBusy(true);
    onNote("");
    try {
      const res = await fetch("/api/owner/free-codes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId, courseId, seats, note: memo }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { onNote(j.reason ?? "出せませんでした。"); return false; }
      setFresh({ company: j.company ?? "", course: j.course ?? "", codes: Array.isArray(j.codes) ? j.codes : [] });
      setMemo("");
      await load();
      return { done: `受講コードを ${j.seats}枚 出しました`, doneBody: "閉じると、上にコードが並びます。コピーして渡してください。" };
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4" data-testid="free">
      <div className="rounded-xl border border-line bg-panel p-4">
        <div className="text-[13px] font-black">無償の受講コードを出す</div>
        <p className="mt-1 text-[11.5px] leading-relaxed text-dim2">
          お金を取らずに受講コードを出します（お詫び・お試し・紹介など）。0円の注文として残り、請求書は出ません。
          <strong className="text-dim">コードを使った人は、選んだ事業者の名簿に入ります。</strong>
          相手の会社がまだ無ければ、先に「会社とつなぐ」で登録してもらってください。
        </p>

        <label className="mb-1 mt-3 block text-[11px] tracking-[2px] text-dim">事業者</label>
        {st.companies.length > 8 && (
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            type="search"
            placeholder="会社名で絞る"
            className="mb-1 w-full rounded-lg border border-line bg-bg px-3 py-2 text-[13px]"
            data-testid="free-company-filter"
          />
        )}
        <select
          value={companyId}
          onChange={(e) => setCompanyId(e.target.value)}
          className="w-full rounded-lg border border-line bg-bg px-3 py-2.5 text-[13px]"
          data-testid="free-company"
        >
          <option value="">選んでください</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>

        <label className="mb-1 mt-3 block text-[11px] tracking-[2px] text-dim">講座</label>
        <select
          value={courseId}
          onChange={(e) => setCourseId(e.target.value)}
          className="w-full rounded-lg border border-line bg-bg px-3 py-2.5 text-[13px]"
          data-testid="free-course"
        >
          <option value="">選んでください</option>
          {st.courses.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>

        <label className="mb-1 mt-3 block text-[11px] tracking-[2px] text-dim">枚数</label>
        <div className="flex items-center gap-2">
          <button className="h-10 w-10 rounded-lg border border-line text-[16px]" onClick={() => setSeats((n) => Math.max(1, n - 1))} aria-label="減らす">−</button>
          <input
            type="number"
            min={1}
            max={50}
            value={seats}
            onChange={(e) => setSeats(Math.min(50, Math.max(1, Number(e.target.value) || 1)))}
            className="w-20 rounded-lg border border-line bg-bg px-2 py-2 text-center text-[16px] font-black"
            data-testid="free-seats"
            aria-label="枚数"
          />
          <button className="h-10 w-10 rounded-lg border border-line text-[16px]" onClick={() => setSeats((n) => Math.min(50, n + 1))} aria-label="増やす">＋</button>
          <span className="text-[11.5px] text-dim2">1人に1枚</span>
        </div>

        <label className="mb-1 mt-3 block text-[11px] tracking-[2px] text-dim">理由（記録に残る・任意）</label>
        <input
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          placeholder="例：コードの行き違いのお詫び／展示会で配布"
          className="w-full rounded-lg border border-line bg-bg px-3 py-2.5 text-[13px]"
          data-testid="free-note"
        />

        <div className="mt-4">
          <Btn
            tone="y"
            dis={busy || !company || !course}
            testid="free-go"
            onClick={() =>
              setAsk({
                title: "無償の受講コードを出しますか",
                body: (
                  <>
                    <div className="text-txt">{company?.name}　{course?.short}　{seats}枚</div>
                    <div className="mt-2">0円の注文として残ります。請求書は出ません。使った人は {company?.name} の名簿に入ります。</div>
                  </>
                ),
                yes: `${seats}枚 出す`,
                done: "受講コードを出しました",
                run: issue,
              })
            }
          >
            {busy ? "…" : "受講コードを出す"}
          </Btn>
        </div>
      </div>

      {/* 出したばかり。閉じるまで残す */}
      {fresh && (
        <div className="mt-3 rounded-xl border border-yel bg-[#1A1F14] p-4" data-testid="free-fresh">
          <div className="flex items-baseline">
            <div className="text-[12px] font-black text-yel">いま出したコード　{fresh.company}　{fresh.course}</div>
            <button onClick={() => setFresh(null)} className="ml-auto text-[11px] text-dim2">閉じる</button>
          </div>
          <div className="mt-2 grid gap-1">
            {fresh.codes.map((c) => (
              <div key={c} className="flex items-center gap-2">
                <span className="font-mono text-[15px] font-black tracking-[2px] text-yel">{showSeatCode(c)}</span>
                <CopyBtn text={showSeatCode(c)} label="コピー" className="ml-auto" />
              </div>
            ))}
          </div>
          {fresh.codes.length > 1 && (
            <div className="mt-2">
              <CopyBtn text={fresh.codes.map(showSeatCode).join("\n")} label={`${fresh.codes.length}枚をまとめてコピー`} testId="free-copy-all" />
            </div>
          )}
          <div className="mt-2 text-[11px] leading-relaxed text-dim2">
            受講する人は、ログインして「受講コードの入力」から打ちます。1つのコードは1人だけ。
          </div>
        </div>
      )}

      {/* これまでに出したもの */}
      <div className="mt-5 text-[11px] tracking-[2px] text-dim">これまでに出した無償のコード</div>
      <div className="mt-1 grid gap-2" data-testid="free-issued">
        {st.issued.map((o) => {
          const free = o.codes.filter((c) => !c.usedAt);
          return (
            <details key={o.id} className="group rounded-xl border border-line bg-panel" data-testid="free-issued-row">
              <summary className="flex cursor-pointer list-none items-baseline gap-2 p-3 text-[12.5px]">
                <span className="inline-block text-[10px] text-yel transition-transform group-open:rotate-90" aria-hidden>▶</span>
                <span className="font-black">{o.company}</span>
                <span className="text-dim">{o.course}　{o.seats}枚</span>
                <span className="ml-auto text-[11px] text-dim2">{day(o.at)}　未使用 {free.length}</span>
              </summary>
              <div className="px-3 pb-3">
                {o.note && <div className="text-[11px] text-dim2">{o.note}</div>}
                <div className="mt-1 grid gap-1">
                  {o.codes.map((c) => (
                    <div key={c.code} className="flex items-center gap-2 text-[12px]">
                      <span className={`font-mono font-black tracking-[2px] ${c.usedAt ? "text-dim2 line-through" : "text-yel"}`}>{showSeatCode(c.code)}</span>
                      <span className="text-[10.5px] text-dim2">{c.usedAt ? `${c.usedBy ?? "受講者"} が ${day(c.usedAt)} に使用` : ""}</span>
                      {!c.usedAt && <CopyBtn text={showSeatCode(c.code)} label="コピー" className="ml-auto" />}
                    </div>
                  ))}
                </div>
              </div>
            </details>
          );
        })}
        {!st.issued.length && <div className="text-[12px] text-dim2">まだありません。</div>}
      </div>
      <AskDone ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}
