import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/server";
import { currentOwner, ownerEmails } from "@/lib/owner";
import { currentUser } from "@/lib/supabase/session";
import { issueSeats, listSeats, type SeatRow } from "@/lib/seats";
import { seller } from "@/content/legal";
import { addNotice } from "@/lib/notice.server";

/* 運営（売っている側）の画面。すべての事業者の注文を見て、
   請求書払いの入金を確認する。

   誰が運営かは環境変数 OWNER_EMAILS で決める（src/lib/owner.ts）。
   データベースに持たせない。担当者の画面から昇格する道を作らないため。 */

export async function GET() {
  const supabase = getServiceClient();
  if (!supabase) {
    return NextResponse.json({ ok: false, reason: "Supabase が未設定です。" }, { status: 503 });
  }
  const owner = await currentOwner();
  if (!owner) {
    /* なぜ開けないかが分かるようにする。
       自分のメールを自分に見せるだけなので、漏れる先は無い */
    const me = await currentUser();
    const n = ownerEmails().length;
    return NextResponse.json(
      {
        ok: false,
        reason: !me
          ? "ログインしてください。"
          : n === 0
            ? "運営がまだ決まっていません。Vercel の環境変数 OWNER_EMAILS に、運営のメールを入れてください。"
            : `いまログインしているのは ${me.email} です。この住所が OWNER_EMAILS に入っていません（いま${n}件）。住所を足すか、入っている住所でログインし直してください。`,
        email: me?.email ?? null,
        owners: n,
      },
      { status: 403 },
    );
  }

  const { data: orders, error: ordersErr } = await supabase
    .from("orders")
    .select(
      /* invoiced_at（請求書を送った日）も読む。**読んでいなかったので、
         本部の画面に「送ったかどうか」を出しようが無かった**
         （げんきさん 2026-09-09「請求書を作成したかどうかが分かりにくい」） */
      "id, company_id, user_id, kind, course_id, group_id, seats, unit_price, amount, method, status, due_date, paid_at, invoiced_at, bill_to, bill_addr, note, created_at",
    )
    .order("created_at", { ascending: false })
    .limit(200);
  /* **読めなかったら、そう言う。**

     ここは `data` だけ受け取って `orders ?? []` と流していた。
     すると、データベースが断っても**画面には「0件」と出る。**
     売った注文が1件も無いのと、読めないのとが同じ見え方になる。

     2026-09-09 に実際に起きた。版を上げる SQL（0029）を流す前に
     新しい画面を出したので、**本部の請求書が丸ごと消えたように見えた。**
     直し方が分かるように、断られた理由をそのまま出す。 */
  if (ordersErr) {
    return NextResponse.json(
      {
        ok: false,
        reason:
          `注文を読めませんでした（${ordersErr.message}）。` +
          "データベースの版が古いときは、Supabase の SQL Editor に " +
          "supabase/apply-all.sql を貼って実行してください。",
      },
      { status: 500 },
    );
  }

  const ids = [...new Set((orders ?? []).map((o) => o.company_id as string).filter(Boolean))];
  /* 個人の注文。買った人の名前を出さないと、誰に請求するのか分からない */
  const buyers = [...new Set((orders ?? []).map((o) => o.user_id as string).filter(Boolean))];
  const orderIds = (orders ?? []).map((o) => o.id as string);

  /* 会社の名前と席は、どちらも注文から引ける。まとめて聞く。
     席は注文で絞る。絞らないと、売れば売るほど全件を読むことになる */
  const [{ data: cos }, { data: seats }, { data: us }] = await Promise.all([
    ids.length
      ? supabase.from("companies").select("id, name").in("id", ids)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    orderIds.length
      ? supabase.from("seats").select("order_id, used_by").in("order_id", orderIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    buyers.length
      ? supabase.from("users").select("id, name, email").in("id", buyers)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
  ]);
  const nameOf = new Map((cos ?? []).map((c) => [c.id as string, c.name as string]));
  const person = new Map((us ?? []).map((u) => [u.id as string, u as Record<string, unknown>]));
  const used = new Map<string, { total: number; used: number }>();
  for (const s of seats ?? []) {
    const k = s.order_id as string;
    const v = used.get(k) ?? { total: 0, used: 0 };
    v.total++;
    if (s.used_by) v.used++;
    used.set(k, v);
  }

  /* ── 1回の申込みを、1枚として返す（0029・0030）──

     講座ごとに行が立つので、そのまま返すと**1回の申込みが
     3枚のカードで並ぶ。**請求書は1枚、入金の確認も1回なのに、
     「入金を確認した」が3つ出て、どれを押せばよいのか分からない
     （げんきさん 2026-09-09）。

     行は明細（items）として中に入れる。金額・人数は足す。
     状態は、どれか1行でも入金待ちなら「入金待ち」。 */
  const row = (o: Record<string, unknown>) => ({
    courseId: (o.course_id as string) ?? null,
    kind: (o.kind as string) ?? null,
    seats: (o.seats as number) ?? 0,
    unitPrice: (o.unit_price as number) ?? 0,
    amount: (o.amount as number) ?? 0,
    seatsIssued: used.get(o.id as string)?.total ?? 0,
    seatsUsed: used.get(o.id as string)?.used ?? 0,
  });

  type Group = {
    id: string;
    groupId: string;
    company_id: string | null;
    user_id: string | null;
    company: string;
    buyerEmail: string | null;
    solo: boolean;
    method: string;
    status: string;
    due_date: string | null;
    paid_at: string | null;
    invoiced_at: string | null;
    bill_to: string | null;
    bill_addr: string | null;
    note: string | null;
    created_at: string;
    items: ReturnType<typeof row>[];
    seats: number;
    amount: number;
    seatsIssued: number;
    seatsUsed: number;
    /** 受講コードの文字そのもの（入金済みの会社の注文だけ）。本部がコピーして配れるように（docs/124） */
    codes: SeatRow[];
  };

  const byGroup = new Map<string, Group>();
  for (const o of orders ?? []) {
    const g = ((o.group_id as string) ?? (o.id as string));
    const it = row(o);
    const cur = byGroup.get(g);
    if (!cur) {
      byGroup.set(g, {
        /* 請求書はどの行から開いても同じ1枚。先頭の行の番号を使う */
        id: o.id as string,
        groupId: g,
        company_id: (o.company_id as string) ?? null,
        user_id: (o.user_id as string) ?? null,
        company:
          nameOf.get(o.company_id as string) ??
          (person.get(o.user_id as string)?.name as string) ??
          "",
        buyerEmail: (person.get(o.user_id as string)?.email as string) ?? null,
        solo: !!o.user_id,
        method: o.method as string,
        status: o.status as string,
        due_date: (o.due_date as string) ?? null,
        paid_at: (o.paid_at as string) ?? null,
        invoiced_at: (o.invoiced_at as string) ?? null,
        bill_to: (o.bill_to as string) ?? null,
        bill_addr: (o.bill_addr as string) ?? null,
        note: (o.note as string) ?? null,
        created_at: o.created_at as string,
        items: [it],
        seats: it.seats,
        amount: it.amount,
        seatsIssued: it.seatsIssued,
        seatsUsed: it.seatsUsed,
        codes: [],
      });
      continue;
    }
    cur.items.push(it);
    cur.seats += it.seats;
    cur.amount += it.amount;
    cur.seatsIssued += it.seatsIssued;
    cur.seatsUsed += it.seatsUsed;
    /* **1行でも入金待ちなら、申込みは入金待ち。**
       半分だけ入金済みに見せると、押し忘れたのかどうか分からない */
    if (cur.status !== "pending" && o.status === "pending") cur.status = "pending";
    /* 送った日は、いちばん古いもの（請求書は1枚） */
    const at = (o.invoiced_at as string) ?? null;
    if (at && (!cur.invoiced_at || at < cur.invoiced_at)) cur.invoiced_at = at;
    if (!at) cur.invoiced_at = cur.invoiced_at;
  }

  /* ── 受講コードの文字（docs/124。げんきさん 2026-12-26「コードを本部からコピーして配れるようにしたい」）──
     お客様の従業員が「ひとりで受ける」で各自に登録していると、会社の名簿に居ないので
     担当者の「配る」が使えない。1人に1つずつコードを渡すしかないのに、本部の画面には
     枚数しか出ていなかった。入金済みの会社の注文（個人の注文は席が本人に固定）だけ、
     文字そのものを返す。数だけ見せても配れない */
  const paidRows = (orders ?? []).filter((o) => o.status === "paid" && !o.user_id && (o.kind ?? "seat") === "seat");
  const seatRows = await listSeats(
    supabase,
    paidRows.map((o) => ({ id: o.id as string, status: o.status as string, course_id: (o.course_id as string) ?? "" })),
  );
  const groupOfOrder = new Map((orders ?? []).map((o) => [o.id as string, ((o.group_id as string) ?? (o.id as string))]));
  for (const s of seatRows) {
    const g = byGroup.get(groupOfOrder.get(s.orderId) ?? "");
    if (g) g.codes.push(s);
  }

  return NextResponse.json({
    ok: true,
    owner,
    /* 請求書を書くときに要る。画面から写せるように、ここで返す */
    invoiceNo: seller().invoiceNo,
    companies: cos ?? [],
    orders: [...byGroup.values()],
  });
}

type Body =
  | { action: "paid"; orderId: string }
  | { action: "cancel"; orderId: string }
  /** 受講コードを1枚追加で出す（docs/124）。入金済みの会社の注文だけ。請求は変えない（本部の判断で足す1枚） */
  | { action: "add_seat"; orderId: string }
  ;

export async function POST(req: NextRequest) {
  const supabase = getServiceClient();
  if (!supabase) {
    return NextResponse.json({ ok: false, reason: "Supabase が未設定です。" }, { status: 503 });
  }
  const owner = await currentOwner();
  if (!owner) {
    return NextResponse.json({ ok: false, reason: "運営だけの操作です。" }, { status: 403 });
  }

  const b = (await req.json().catch(() => ({}))) as Partial<Body>;


  const id = ("orderId" in b ? b.orderId : "") ?? "";
  if (!id) {
    return NextResponse.json({ ok: false, reason: "注文が分かりません。" }, { status: 400 });
  }
  const { data: order , error: orderErr } = await supabase
    .from("orders")
    .select("id, seats, status, method, kind, user_id, ordered_by, group_id, course_id")
    .eq("id", id)
    .maybeSingle();
  if (orderErr) return NextResponse.json({ ok: false, reason: `注文を読めませんでした（${orderErr.message}）` }, { status: 500 });
  if (!order) {
    return NextResponse.json({ ok: false, reason: "その注文がありません。" }, { status: 404 });
  }

  /* ── 受講コードを1枚追加で出す（docs/124）──
     従業員が各自で登録していて「配る」が使えない会社に、本部がその場で1枚渡すため。
     入金済みの会社の注文にだけ足す。入金待ちに足すと払わずに受講できる。
     個人の注文（user_id）は席が本人に固定なので足さない。請求書の額と枚数は変えない
     （本部の判断で足す1枚。何枚足したかは seatsIssued と seats の差で分かる） */
  if (b.action === "add_seat") {
    if (order.user_id) {
      return NextResponse.json({ ok: false, reason: "個人の注文には受講コードを足せません。" }, { status: 409 });
    }
    if ((order.kind ?? "seat") !== "seat") {
      return NextResponse.json({ ok: false, reason: "実務トレーニングの注文には受講コードがありません。" }, { status: 409 });
    }
    if (order.status !== "paid") {
      return NextResponse.json({ ok: false, reason: "入金済みの注文にだけ足せます。先に入金を確認してください。" }, { status: 409 });
    }
    const made = await issueSeats(supabase, id, 1);
    if (made !== 1) {
      return NextResponse.json({ ok: false, reason: "受講コードを作れませんでした。もう一度お試しください。" }, { status: 500 });
    }
    const [row] = await listSeats(supabase, [{ id, status: "paid", course_id: (order.course_id as string) ?? "" }]);
    const fresh = (await listSeats(supabase, [{ id, status: "paid", course_id: (order.course_id as string) ?? "" }]))
      .filter((s) => !s.usedAt)
      .sort((a, b) => `${b.expiresAt ?? ""}`.localeCompare(`${a.expiresAt ?? ""}`))[0] ?? row;
    /* 担当者にも知らせる（配るのはその担当者。本部が代わりに渡すこともある） */
    await addNotice(order.ordered_by as string, "seat", { courseId: (order.course_id as string) ?? null });
    return NextResponse.json({ ok: true, code: fresh?.code ?? "" });
  }

  if (b.action === "cancel") {
    if (order.status === "paid") {
      return NextResponse.json(
        { ok: false, reason: "入金済みの注文は取り消せません。返金は Stripe 側で。" },
        { status: 409 },
      );
    }
    const { error } = await supabase.from("orders").update({ status: "cancelled" }).eq("id", id);
    if (error) return NextResponse.json({ ok: false, reason: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  /* 入金を確認した（請求書払い）。カード払いは webhook が立てるので、ここでは触らない */
  if (order.status === "paid") return NextResponse.json({ ok: true, already: true });
  /* 取り消した注文は、あとから入金にしない。
     ここを見ていなかったので、取り消したものを「入金を確認した」で
     生き返らせて受講コードを出せてしまっていた */
  if (order.status !== "pending") {
    return NextResponse.json(
      { ok: false, reason: `その注文は「${order.status}」です。入金にはできません。` },
      { status: 409 },
    );
  }

  /* ── ひとりで受ける（0039）──
     個人の受講コードの注文は、入金を立てると同時に**本人の席が立つ**。
     コードを配る・打つ、という手順が無い。二度押しても席は増えない
     （pay_solo_seat が数えている）。カード払いでも、Stripe の知らせが
     届かなかったときに運営がここから立てられるようにしておく */
  if (order.user_id && order.kind === "seat") {
    const { data: done, error: soloErr } = await supabase.rpc("pay_solo_seat", { p_order: id });
    if (soloErr) {
      return NextResponse.json({ ok: false, reason: soloErr.message }, { status: 500 });
    }
    if (done === false) {
      return NextResponse.json({ ok: false, reason: "その注文がありません。" }, { status: 404 });
    }
    /* 買った本人に返す。押すと、その講座がそのまま開く */
    await addNotice(order.user_id as string, "opened", { courseId: (order.course_id as string) ?? null });
    return NextResponse.json({ ok: true, granted: true });
  }

  /* 個人の注文は、入金を立てると同時に利用権が付く。
     2つに分けると、片方だけ通ったときに
     「払ったのに開かない」「開いているのに未入金」が起きる */
  if (order.user_id) {
    const { data: by , error: byErr } = await supabase
      .from("users")
      .select("id")
      .eq("email", owner)
      .maybeSingle();
    if (byErr) console.error("owner/orders 押した人を読めない", byErr.message);
    const { data: done, error: soloErr } = await supabase.rpc("pay_solo_order", {
      p_order: id,
      p_by: (by?.id as string) ?? null,
    });
    if (soloErr) {
      return NextResponse.json({ ok: false, reason: soloErr.message }, { status: 500 });
    }
    if (done === false) {
      return NextResponse.json({ ok: false, reason: "その注文がありません。" }, { status: 404 });
    }
    /* 買った本人に返す。入金を確認しても、相手は開くまで分からない。
       個人の注文は実務トレーニングだけ（pay_solo_order が見ている） */
    await addNotice(order.user_id as string, "train");
    return NextResponse.json({ ok: true, granted: true });
  }
  if (order.method === "card") {
    return NextResponse.json(
      { ok: false, reason: "カード払いの入金は Stripe からの知らせで立ちます。" },
      { status: 409 },
    );
  }
  /* ── 申込みまるごと入金にする ──

     複数の講座をまとめて申し込めるので（0029）、1回の申込みが
     講座ごとの行に分かれている。**請求書は1枚、振込も1回。**
     だから立てるのも1回で、group の行を全部いっぺんに入金にする。

     行ごとに押させると、押し忘れた講座だけ受講コードが出ない。
     「足場は届いたのに石綿が来ない」になり、原因が分からない。 */
  const group = (order.group_id as string) ?? id;

  /* 「入金待ちのものだけ」を入金にする。
     状態を読んでから書くまでの間に、もう一方が先に立てているかもしれない。
     窓を2つ開けて同時に押すと、どちらも「未入金」を見て、
     どちらも受講コードを作っていた（人数の2倍出る）。
     ここで pending を条件にしておけば、後から来た方は0件になる */
  const { data: won, error } = await supabase
    .from("orders")
    .update({ status: "paid", paid_at: new Date().toISOString() })
    .eq("group_id", group)
    .eq("status", "pending")
    .select("id, seats, ordered_by");
  if (error) return NextResponse.json({ ok: false, reason: error.message }, { status: 500 });
  if (!won?.length) {
    /* 先に誰かが立てた。受講コードはその人が作っているので、ここでは作らない */
    return NextResponse.json({ ok: true, already: true });
  }

  /* ここで受講コードを作る。**行ごとに、その講座のぶんだけ。**
     申込みのときには作らない（払わずに受講できてしまう）。
     すでにある枚数を数えてから足すので、二度押しても増えない */
  let made = 0;
  for (const row of won) {
    const rid = row.id as string;
    const { count } = await supabase
      .from("seats")
      .select("id", { count: "exact", head: true })
      .eq("order_id", rid);
    const short = (row.seats as number) - (count ?? 0);
    if (short > 0) made += await issueSeats(supabase, rid, short);
  }
  /* 申し込んだ担当者に返す。コードが出たことが伝わらないと、
     受講する人に配られないまま止まる。
     **申込み1件につき1回。**講座の数だけ鳴らさない */
  await addNotice((order.ordered_by as string | null) ?? (won[0].ordered_by as string | null), "seat");
  return NextResponse.json({ ok: true, seatsIssued: made, orders: won.length });
}
