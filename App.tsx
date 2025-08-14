import React, { useEffect, useMemo, useRef, useState } from "react";

// Chat型キャッシュフロー管理 V2.5（ライトUI・設定復活・4パターン入力）
// 入力パターン：
//  1) 820                → 当日の生活費
//  2) 交際費2300         → 交際費から減算（スペース無しOK）
//  3) 8/13 820           → 指定日の生活費
//  4) 8/13 取り消し/取消 → 指定日の入力を全取消（生活費/交際費とも）スペース無しOK
// 仕様：Ctrl+Enterで送信／Enterは改行。日付省略は常に当日。期間外は「記録のみ」で残高は更新しない。

// ---- ヘルパー ----
const pad = (n: number) => String(n).padStart(2, "0");
const toISO = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromISO = (iso: string) => {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date(NaN);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};
const fromMMDD = (mmdd: string, year: number) => {
  const m = mmdd.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) return null;
  return new Date(year, Number(m[1]) - 1, Number(m[2]));
};
const fmtMMDD = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
const todayLocal = () => {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
};

// ---- 型 ----
interface Settings {
  dailyCap: number;
  entInit: number;
  periodStart: string; // YYYY-MM-DD
  periodEnd: string; // YYYY-MM-DD
}
interface Spend {
  date: string; // YYYY-MM-DD
  amount: number;
  memo?: string;
}
interface Ent {
  date: string;
  amount: number;
  memo?: string;
}
interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
}
interface State {
  settings: Settings;
  spends: Spend[];
  ents: Ent[];
  messages: Message[];
}

const LS_KEY = "cashflow_v25";

function defaultSettings(): Settings {
  return {
    dailyCap: 1000,
    entInit: 13000,
    periodStart: "2025-08-13",
    periodEnd: "2025-08-25",
  };
}
function loadState(): State {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw) as State;
  } catch {}
  return { settings: defaultSettings(), spends: [], ents: [], messages: [] };
}
function saveState(s: State) {
  localStorage.setItem(LS_KEY, JSON.stringify(s));
}

// 期間判定
function inPeriod(iso: string, s: Settings) {
  return iso >= s.periodStart && iso <= s.periodEnd;
}

// 残高再計算（生活費の余りは交際費に加算、超過は交際費から減算。交際費直接は減算）
function recompute(settings: Settings, spends: Spend[], ents: Ent[]) {
  const totals = new Map<string, number>(); // 日別合計
  for (const x of spends)
    totals.set(x.date, (totals.get(x.date) || 0) + x.amount);

  let surplus = 0; // 余り（交際費へ加算）
  let over = 0; // 超過（交際費から減算）
  for (const [date, sum] of totals) {
    if (!inPeriod(date, settings)) continue;
    if (sum <= settings.dailyCap) surplus += settings.dailyCap - sum;
    else over += sum - settings.dailyCap;
  }

  let entDirect = 0;
  for (const e of ents) if (inPeriod(e.date, settings)) entDirect += e.amount;

  const entRemain = settings.entInit + surplus - over - entDirect;
  return { entRemain, surplus, over, entDirect };
}

export default function App() {
  const [state, setState] = useState<State>(() => loadState());
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    saveState(state);
  }, [state]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [state.messages.length]);

  const stats = useMemo(
    () => recompute(state.settings, state.spends, state.ents),
    [state.settings, state.spends, state.ents]
  );
  const periodYear = useMemo(
    () => new Date(state.settings.periodStart).getFullYear(),
    [state.settings.periodStart]
  );

  function addMsg(role: Message["role"], text: string) {
    setState((s) => ({
      ...s,
      messages: [
        ...s.messages,
        { id: Math.random().toString(36).slice(2), role, text },
      ],
    }));
  }

  // 出力整形
  function outSpend(
    dateISO: string,
    verdict: "○" | "×" | "期間外",
    amount: number,
    prevEnt: number,
    nextEnt: number,
    memo?: string,
    note?: string
  ) {
    const d = fromISO(dateISO);
    const mmdd = fmtMMDD(d);
    const rem = verdict === "○" ? state.settings.dailyCap - amount : null;
    const memoL = memo ? `\nメモ：${memo}` : "\nメモ：-";
    const noteL = note ? `\n※${note}` : "";
    return `${mmdd} 判定：${verdict}\n本日の支出：${amount}円（余り${
      rem !== null ? rem + "円" : "—"
    }）\n交際費残高：${prevEnt} → ${nextEnt}円${memoL}${noteL}`;
  }
  function outEnt(
    dateISO: string,
    amount: number,
    prevEnt: number,
    nextEnt: number,
    memo?: string,
    note?: string
  ) {
    const d = fromISO(dateISO);
    const mmdd = fmtMMDD(d);
    const memoL = memo ? `\nメモ：${memo}` : "\nメモ：-";
    const noteL = note ? `\n※${note}` : "";
    return `${mmdd} 判定：交際費使用\n使用額：${amount}円\n交際費残高：${prevEnt} → ${nextEnt}円${memoL}${noteL}`;
  }

  // コマンド解析（4パターン＋取消）
  function parseAndRun(raw: string) {
    const text = raw.trim();
    if (!text) return;
    addMsg("user", raw);

    const today = todayLocal();
    const todayISO = toISO(today);

    // 4) 8/13 取り消し / 8/13取消
    let m = text.match(/^(\d{1,2})\/(\d{1,2})\s*(取り消し|取消)$/);
    if (m) {
      const d = fromMMDD(`${m[1]}/${m[2]}`, periodYear);
      if (!d) {
        addMsg("assistant", "日付形式が不正です");
        return;
      }
      const iso = toISO(d);
      const before = recompute(
        state.settings,
        state.spends,
        state.ents
      ).entRemain;
      const nextSpends = state.spends.filter((s) => s.date !== iso);
      const nextEnts = state.ents.filter((e) => e.date !== iso);
      const after = recompute(state.settings, nextSpends, nextEnts).entRemain;
      setState((s) => ({ ...s, spends: nextSpends, ents: nextEnts }));
      addMsg(
        "assistant",
        `${fmtMMDD(
          d
        )} の入力を取り消しました。\n交際費残高：${before} → ${after}円`
      );
      return;
    }

    // 2) 交際費2300 / 交際費 2300
    m = text.match(/^交際費\s*(\d+)\s*(.*)$/);
    if (m) {
      const amount = Number(m[1]);
      const memo = m[2]?.trim() || undefined;
      const iso = todayISO;
      const before = stats.entRemain;
      const out = !inPeriod(iso, state.settings);
      const nextEnts = [...state.ents, { date: iso, amount, memo }];
      const after = out
        ? before
        : recompute(state.settings, state.spends, nextEnts).entRemain;
      setState((s) => ({ ...s, ents: nextEnts }));
      addMsg(
        "assistant",
        outEnt(
          iso,
          amount,
          before,
          after,
          memo,
          out ? "期間外のため記録のみ（残高は更新しません）" : undefined
        )
      );
      return;
    }

    // 3) 8/13 820（指定日の生活費）
    m = text.match(/^(\d{1,2})\/(\d{1,2})\s*(\d+)\s*(.*)$/);
    if (m) {
      const d = fromMMDD(`${m[1]}/${m[2]}`, periodYear);
      if (!d) {
        addMsg("assistant", "日付形式が不正です");
        return;
      }
      const iso = toISO(d);
      const amount = Number(m[3]);
      const memo = m[4]?.trim() || undefined;
      const before = stats.entRemain;
      const out = !inPeriod(iso, state.settings);
      const nextSpends = [...state.spends, { date: iso, amount, memo }];
      const nextStats = recompute(state.settings, nextSpends, state.ents);
      if (out) {
        setState((s) => ({ ...s, spends: nextSpends }));
        addMsg(
          "assistant",
          outSpend(
            iso,
            "期間外",
            amount,
            before,
            before,
            memo,
            "期間外のため記録のみ（残高は更新しません）"
          )
        );
        return;
      }
      // 期間内 → ○/× 判定
      const totals = new Map<string, number>();
      for (const s of nextSpends)
        if (inPeriod(s.date, state.settings))
          totals.set(s.date, (totals.get(s.date) || 0) + s.amount);
      const totalToday = totals.get(iso) || 0;
      const verdict: "○" | "×" =
        totalToday <= state.settings.dailyCap ? "○" : "×";
      setState((s) => ({ ...s, spends: nextSpends }));
      addMsg(
        "assistant",
        outSpend(iso, verdict, totalToday, before, nextStats.entRemain, memo)
      );
      return;
    }

    // 1) 820（当日の生活費）
    m = text.match(/^(\d+)\s*(.*)$/);
    if (m) {
      const amount = Number(m[1]);
      const memo = m[2]?.trim() || undefined;
      const iso = todayISO;
      const before = stats.entRemain;
      const nextSpends = [...state.spends, { date: iso, amount, memo }];
      const out = !inPeriod(iso, state.settings);
      const nextStats = recompute(state.settings, nextSpends, state.ents);
      if (out) {
        setState((s) => ({ ...s, spends: nextSpends }));
        addMsg(
          "assistant",
          outSpend(
            iso,
            "期間外",
            amount,
            before,
            before,
            memo,
            "期間外のため記録のみ（残高は更新しません）"
          )
        );
        return;
      }
      const totals = new Map<string, number>();
      for (const s of nextSpends)
        if (inPeriod(s.date, state.settings))
          totals.set(s.date, (totals.get(s.date) || 0) + s.amount);
      const totalToday = totals.get(iso) || 0;
      const verdict: "○" | "×" =
        totalToday <= state.settings.dailyCap ? "○" : "×";
      setState((s) => ({ ...s, spends: nextSpends }));
      addMsg(
        "assistant",
        outSpend(iso, verdict, totalToday, before, nextStats.entRemain, memo)
      );
      return;
    }

    addMsg(
      "assistant",
      "不明なコマンドです。例：820 / 交際費2300 / 8/13 820 / 8/13 取り消し"
    );
  }

  // UI
  const [showSettings, setShowSettings] = useState(false);

  function updateSettings(next: Partial<Settings>) {
    setState((s) => ({ ...s, settings: { ...s.settings, ...next } }));
  }
  function resetAll() {
    setState((s) => ({ ...s, spends: [], ents: [], messages: [] }));
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#f8fafc",
        color: "#0f172a",
        display: "flex",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 840,
          background: "#ffffff",
          borderRadius: 16,
          boxShadow: "0 8px 24px rgba(15,23,42,0.08)",
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "12px 16px",
            borderBottom: "1px solid #e2e8f0",
          }}
        >
          <div>
            <div style={{ fontWeight: 700 }}>
              キャッシュフロー管理（生活費/交際費 別管理）
            </div>
            <div style={{ fontSize: 12, color: "#64748b" }}>
              期間 {state.settings.periodStart.slice(5).replace("-", "/")}〜
              {state.settings.periodEnd.slice(5).replace("-", "/")}｜日上限{" "}
              {state.settings.dailyCap.toLocaleString()}円｜交際費残高{" "}
              {stats.entRemain.toLocaleString()}円（予算{" "}
              {state.settings.entInit.toLocaleString()}円）
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={() => setShowSettings((v) => !v)}
              style={{
                padding: "6px 10px",
                borderRadius: 10,
                background: "#eef2f7",
              }}
            >
              設定
            </button>
          </div>
        </div>

        {showSettings && (
          <div
            style={{
              padding: 16,
              borderBottom: "1px solid #e2e8f0",
              background: "#f9fafb",
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0,1fr))",
              gap: 12,
            }}
          >
            <label style={{ fontSize: 12 }}>
              期間開始
              <input
                type="date"
                value={state.settings.periodStart}
                onChange={(e) =>
                  updateSettings({ periodStart: e.target.value })
                }
                style={{
                  display: "block",
                  marginTop: 6,
                  padding: "8px 10px",
                  border: "1px solid #cbd5e1",
                  borderRadius: 10,
                  width: "100%",
                }}
              />
            </label>
            <label style={{ fontSize: 12 }}>
              期間終了
              <input
                type="date"
                value={state.settings.periodEnd}
                onChange={(e) => updateSettings({ periodEnd: e.target.value })}
                style={{
                  display: "block",
                  marginTop: 6,
                  padding: "8px 10px",
                  border: "1px solid #cbd5e1",
                  borderRadius: 10,
                  width: "100%",
                }}
              />
            </label>
            <label style={{ fontSize: 12 }}>
              生活費・日上限
              <input
                type="number"
                value={state.settings.dailyCap}
                onChange={(e) =>
                  updateSettings({
                    dailyCap: Math.max(
                      0,
                      Math.round(Number(e.target.value) || 0)
                    ),
                  })
                }
                style={{
                  display: "block",
                  marginTop: 6,
                  padding: "8px 10px",
                  border: "1px solid #cbd5e1",
                  borderRadius: 10,
                  width: "100%",
                }}
              />
            </label>
            <label style={{ fontSize: 12 }}>
              交際費・予算
              <input
                type="number"
                value={state.settings.entInit}
                onChange={(e) =>
                  updateSettings({
                    entInit: Math.max(
                      0,
                      Math.round(Number(e.target.value) || 0)
                    ),
                  })
                }
                style={{
                  display: "block",
                  marginTop: 6,
                  padding: "8px 10px",
                  border: "1px solid #cbd5e1",
                  borderRadius: 10,
                  width: "100%",
                }}
              />
            </label>
            <div
              style={{
                gridColumn: "1 / -1",
                display: "flex",
                gap: 8,
                alignItems: "center",
                marginTop: 4,
              }}
            >
              <button
                onClick={resetAll}
                style={{
                  padding: "8px 12px",
                  borderRadius: 10,
                  background: "#fee2e2",
                  color: "#991b1b",
                }}
              >
                全データをリセット
              </button>
              <span style={{ fontSize: 12, color: "#64748b" }}>
                ※ このボタンからのみリセットできます（入力例からは削除済み）
              </span>
            </div>
          </div>
        )}

        {/* Messages */}
        <div
          style={{
            minHeight: "50vh",
            maxHeight: "60vh",
            overflowY: "auto",
            padding: 16,
            background: "#ffffff",
          }}
        >
          {state.messages.length === 0 && (
            <div style={{ fontSize: 12, color: "#64748b" }}>
              入力例：820（当日の生活費）／交際費2300（交際費使用）／8/13
              820（指定日）／8/13 取り消し（取消）
            </div>
          )}
          {state.messages.map((m) => (
            <div
              key={m.id}
              style={{
                maxWidth: "85%",
                padding: 12,
                borderRadius: 12,
                marginBottom: 10,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                background: m.role === "user" ? "#0f172a" : "#f1f5f9",
                color: m.role === "user" ? "#ffffff" : "#0f172a",
                marginLeft: m.role === "user" ? "auto" : 0,
              }}
            >
              {m.text}
            </div>
          ))}
          <div ref={endRef} />
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            parseAndRun(input);
            setInput("");
          }}
          style={{
            display: "flex",
            gap: 8,
            padding: 16,
            borderTop: "1px solid #e2e8f0",
            background: "#fff",
          }}
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e as React.KeyboardEvent).ctrlKey) {
                e.preventDefault();
                (e.currentTarget.form as HTMLFormElement)?.requestSubmit();
              }
            }}
            placeholder="例：820 / 交際費2300 / 8/13 820 / 8/13 取り消し（Ctrl+Enterで送信）"
            style={{
              flex: 1,
              height: 96,
              resize: "vertical",
              padding: "10px 12px",
              border: "1px solid #cbd5e1",
              borderRadius: 12,
            }}
          />
          <button
            type="submit"
            style={{
              padding: "10px 16px",
              borderRadius: 12,
              background: "#0f172a",
              color: "#fff",
            }}
          >
            送信
          </button>
        </form>
      </div>
    </div>
  );
}
