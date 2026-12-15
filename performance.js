// 実績タブ。
// （A-27 で app.js から分けた）
import { PERFORMANCE_DIR, AUTO_PERFORMANCE_DIR, summarizeAutoPerformance, performanceTargets, listTreeDir } from "./domain.js";
import { state } from "./state.js";
import { $, el } from "./ui.js";

// ---------- 実績タブ ----------
// 公開ページから毎日自動で記録したスキとフォロワー（data/performance-auto/）を見せる。
// 手入力の記録（data/performance/）は 2026-12-15 に画面から外した（データは残す。「前回の記録から何日」にだけ日付を使う）

/** 読み込む記録の数（新しい順）。表示に使うのは最新とその前だけなので、古いものまでは読まない */
const PERFORMANCE_KEEP = 12;

export async function loadPerformance(tree) {
  const files = listTreeDir(tree, PERFORMANCE_DIR).filter((e) => e.type === "file" && /^\d{4}-\d{2}-\d{2}\.json$/.test(e.name));
  const recent = files.slice(-PERFORMANCE_KEEP);
  const records = await Promise.all(recent.map((f) => state.gh.treeJson(tree, `${PERFORMANCE_DIR}/${f.name}`).catch(() => null)));
  // 自動の記録（公開ページのスキ・フォロワー）は、最新と前回の2つだけ読む
  const autoFiles = listTreeDir(tree, AUTO_PERFORMANCE_DIR).filter((e) => e.type === "file" && /^\d{4}-\d{2}-\d{2}\.json$/.test(e.name)).slice(-2);
  const auto = await Promise.all(autoFiles.map((f) => state.gh.treeJson(tree, `${AUTO_PERFORMANCE_DIR}/${f.name}`).catch(() => null)));
  // ids は全部の記録の日付（「前回の記録から何日」に使う。中身は読まない）
  return { records: records.filter(Boolean), broken: records.filter((r) => !r).length, total: files.length, ids: files.map((f) => f.name.slice(0, 10)), auto: summarizeAutoPerformance(auto.filter(Boolean)) };
}

const fmt = (n) => (typeof n === "number" ? n.toLocaleString("ja-JP") : "—");

/** 前回との差（増えたら緑）。差が出せないときは何も出さない */
function deltaEl(d, unit = "") {
  if (typeof d !== "number") return null;
  return el("span", { class: `delta${d > 0 ? " up" : ""}` }, `${d > 0 ? "+" : d < 0 ? "−" : "±"}${fmt(Math.abs(d))}${unit}`);
}

function statTile(label, value, d, unit = "") {
  return el("div", { class: "stat" },
    el("div", { class: "label" }, label),
    el("div", { class: "value" }, `${fmt(value)}${typeof value === "number" ? unit : ""}`),
    el("div", { class: "delta" }, typeof d === "number" ? ["前回から ", deltaEl(d, unit)] : "\u00a0"),
  );
}

/** 自動の記録（毎日、公開ページから）のまとめ。ページビュー・販売件数は入らない */
function autoBlock(auto, targets, showRows) {
  if (!auto) {
    return el("p", { class: "muted" }, "スキとフォロワーは、毎日夜に公開ページから自動で記録されます（最初の記録はまだありません）。");
  }
  const when = auto.recorded_at.slice(5, 16).replace("-", "/").replace("T", " ");
  return el("div", { class: "card" },
    el("div", { class: "title" }, "自動の記録（公開ページから）"),
    el("div", { class: "meta" }, `${when} の記録`, auto.previous_id ? `（前回 ${auto.previous_id} から）` : ""),
    el("div", { class: "stats" },
      statTile("スキ（合計）", auto.likes_total, auto.d_likes_total),
      statTile("フォロワー", auto.followers, auto.d_followers, "人"),
    ),
    ...(showRows ? targets : []).map((t) => {
      const v = auto.byKey[t.key];
      if (!v) return null;
      return el("div", { class: "meta" }, `${t.part_label}「${t.title}」 スキ ${fmt(v.likes)} `, deltaEl(v.d_likes), v.error ? "（取得できませんでした）" : "");
    }),
    auto.errors > 0 && el("div", { class: "warn" }, `${auto.errors}件は取得できませんでした。続くときは Claude Code に「performance-auto が失敗している」と知らせてください`),
    el("p", { class: "muted" }, "誰でも見られる記事ページの値を毎日自動で記録しています。ページビュー・販売件数・売上はログインが必要なので、note の「ダッシュボード」と「売上管理」で見てください。"),
  );
}

export function renderPerformance() {
  const root = $("tab-performance");
  const targets = performanceTargets(state.snapshot.articles.map((a) => a.meta));
  const children = [el("h2", {}, "実績（自分の note の数字）")];
  if (targets.length === 0) children.push(el("p", { class: "muted" }, "公開を記録した記事がまだありません。"));
  else children.push(autoBlock(state.snapshot.performance.auto, targets, true));
  root.replaceChildren(...children);
}
