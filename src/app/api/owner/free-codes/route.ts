import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/server";
import { currentOwner } from "@/lib/owner";
import { currentUser } from "@/lib/supabase/session";
import { issueSeats, listSeats } from "@/lib/seats";
import { findCourse, readyCourses } from "@/content/courses";
import { companyAdmins } from "@/lib/membership.server";
import { addNotices } from "@/lib/notice.server";

/* 本部の「コード発行」（docs/125）。運営だけ。

   げんきさん（2026-12-26）「本部画面にコード発行画面出したい。フリーで使えるやつ」。
   お金を取らずに受講コードを出したいとき（お詫び・お試し・紹介・展示会）のための口。

   ── 作り ──
   受講コード（seats）は必ず注文（orders）にぶら下がる。だから **0円の注文**を立てて、
   その場で入金済みにし、枚数ぶんのコードを出す。請求書は出ない（amount 0 と【無償】の印）。
   元帳の売上には 0 円で入るので、数字は汚れない。

   ── 事業者を選ばせる理由 ──
   コードを使った人は、**その注文の事業者の名簿に入る**（redeem_seat が users.company_id を書く）。
   だから「誰の名簿に入れるか」を本部が決めてから出す。相手の会社がまだ無ければ、
   先に会社を登録してもらう（/join）。本部の会社を選べば本部の名簿に入る。 */

const FREE_MARK = "【無償】";

export async function GET() {
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ ok: false, reason: "Supabase が未設定です。" }, { status: 503 });
  const owner = await currentOwner();
  if (!owner) return NextResponse.json({ ok: false, reason: "運営だけの画面です。" }, { status: 403 });

  const [{ data: cos, error: coErr }, { data: free, error: fErr }] = await Promise.all([
    supabase.from("companies").select("id, name").order("name"),
    supabase
      .from("orders")
      .select("id, company_id, course_id, seats, note, created_at, status")
      .eq("amount", 0)
      .like("note", `${FREE_MARK}%`)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);
  if (coErr) return NextResponse.json({ ok: false, reason: `事業者を読めませんでした（${coErr.message}）` }, { status: 500 });
  if (fErr) return NextResponse.json({ ok: false, reason: `発行の記録を読めませんでした（${fErr.message}）` }, { status: 500 });

  const name = new Map((cos ?? []).map((c) => [c.id as string, (c.name as string) ?? ""]));
  const codes = await listSeats(
    supabase,
    (free ?? []).map((o) => ({ id: o.id as string, status: o.status as string, course_id: (o.course_id as string) ?? "" })),
  );
  const byOrder = new Map<string, typeof codes>();
  for (const c of codes) {
    const a = byOrder.get(c.orderId) ?? [];
    a.push(c);
    byOrder.set(c.orderId, a);
  }

  return NextResponse.json({
    ok: true,
    companies: (cos ?? []).map((c) => ({ id: c.id as string, name: (c.name as string) ?? "" })),
    courses: readyCourses().map((c) => ({ id: c.id, short: c.short, name: c.name })),
    issued: (free ?? []).map((o) => ({
      id: o.id as string,
      companyId: o.company_id as string,
      company: name.get(o.company_id as string) ?? "",
      courseId: (o.course_id as string) ?? "",
      course: findCourse(o.course_id as string)?.short ?? "教育",
      seats: Number(o.seats) || 0,
      note: ((o.note as string) ?? "").replace(FREE_MARK, "").trim(),
      at: o.created_at as string,
      codes: byOrder.get(o.id as string) ?? [],
    })),
  });
}

type Body = { companyId?: unknown; courseId?: unknown; seats?: unknown; note?: unknown };

export async function POST(req: NextRequest) {
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ ok: false, reason: "Supabase が未設定です。" }, { status: 503 });
  const owner = await currentOwner();
  if (!owner) return NextResponse.json({ ok: false, reason: "運営だけの操作です。" }, { status: 403 });

  const b = (await req.json().catch(() => ({}))) as Body;
  const companyId = String(b.companyId ?? "").trim();
  const course = findCourse(String(b.courseId ?? ""));
  const seats = Number(b.seats);
  const note = String(b.note ?? "").trim().slice(0, 200);
  if (!companyId) return NextResponse.json({ ok: false, reason: "事業者を選んでください。" }, { status: 400 });
  if (!course) return NextResponse.json({ ok: false, reason: "講座を選んでください。" }, { status: 400 });
  if (!Number.isInteger(seats) || seats < 1 || seats > 50) {
    return NextResponse.json({ ok: false, reason: "枚数は 1〜50 で。" }, { status: 400 });
  }

  const { data: co, error: coErr } = await supabase.from("companies").select("id, name").eq("id", companyId).maybeSingle();
  if (coErr) return NextResponse.json({ ok: false, reason: `事業者を読めませんでした（${coErr.message}）` }, { status: 500 });
  if (!co) return NextResponse.json({ ok: false, reason: "その事業者がありません。" }, { status: 404 });

  /* 押した運営の人（記録のため）。居なくても出す */
  const me = await currentUser();
  const now = new Date();
  const { data: made, error } = await supabase
    .from("orders")
    .insert({
      company_id: companyId,
      group_id: randomUUID(),
      course_id: course.id,
      kind: "seat",
      seats,
      unit_price: 0,
      amount: 0,
      method: "invoice",
      status: "paid",
      paid_at: now.toISOString(),
      ordered_by: me?.id ?? null,
      note: `${FREE_MARK}本部発行${note ? `：${note}` : ""}`,
    })
    .select("id")
    .single();
  if (error || !made) return NextResponse.json({ ok: false, reason: error?.message ?? "作れません" }, { status: 500 });

  const orderId = made.id as string;
  const issued = await issueSeats(supabase, orderId, seats);
  const codes = await listSeats(supabase, [{ id: orderId, status: "paid", course_id: course.id }]);
  /* その会社の担当者にも「受講コードが出ました」。無ければ誰にも届かない（本部が直接渡す） */
  await addNotices(await companyAdmins(supabase, companyId), "seat", { courseId: course.id });

  return NextResponse.json({
    ok: true,
    orderId,
    company: (co.name as string) ?? "",
    course: course.short,
    seats: issued,
    codes: codes.map((c) => c.code),
  });
}
