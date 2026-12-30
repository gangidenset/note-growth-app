// メモタブ（A-38 話して書くネタ帳）。
// 話した・書いた内容を端末に自動保存し、ネタ帳（data/memos/）に残す。メモを芯にした執筆依頼（data/requests/write-*.txt、mode: memo）を作る。
// 赤いライン: 記事の形ごとのメモの量の目安。話すほど目盛りが上から埋まる
// ネタ帳のメモは、カードの「書き直す」で上のメモ帳に出して直し、「書き直しを保存」で同じファイルに保存する（A-40）
import { buildMemoFile, buildMemoWriteRequest, editMemoFile, listTreeDir, MEMO_DIR, MEMO_FILE_NAME, memoGauge, memoLength, memoUsage, parseMemoFile, parseWriteRequest, WRITE_FORMATS } from "./domain.js";
import { reload } from "./load.js";
import { commitChange, state } from "./state.js";
import { $, copy, el, errorText, notice, openDialog, toast } from "./ui.js";

const MEMO_DRAFT_KEY = "ngt-memo-draft";

/** ネタ帳のメモ（読み込んだもの）と、この記事に使うと選んだメモ */
let memos = [];
const selected = new Set();
/** 書き直し中のネタ帳のメモ（{ path, text, created_at, usedBy, raw }）。書き直し中でなければ null */
let editing = null;
/** 端末から戻した、書き直し中のメモの場所（ネタ帳を読み込んだら editing に置き換える） */
let editingPath = null;

// ---------- 入力中のメモ（端末に自動保存） ----------

function saveDraft() {
  try {
    const text = $("memo-text").value;
    const draft = { text, format: $("memo-format").value, selected: [...selected], editing: editing?.path ?? editingPath, savedAt: new Date().toISOString() };
    if (text.trim() === "" && selected.size === 0 && !draft.editing) localStorage.removeItem(MEMO_DRAFT_KEY);
    else localStorage.setItem(MEMO_DRAFT_KEY, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function restoreMemoDraft() {
  let draft = null;
  try {
    draft = JSON.parse(localStorage.getItem(MEMO_DRAFT_KEY) ?? "null");
  } catch {
    draft = null;
  }
  if (draft && typeof draft === "object") {
    if (typeof draft.text === "string") $("memo-text").value = draft.text;
    if (draft.format in WRITE_FORMATS) $("memo-format").value = draft.format;
    if (Array.isArray(draft.selected)) for (const p of draft.selected) if (typeof p === "string") selected.add(p);
    if (typeof draft.editing === "string") editingPath = draft.editing;
  }
  updateGauge();
}

let draftTimer;
export function onMemoInput() {
  updateGauge();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 500);
}

export function onMemoFormat() {
  updateGauge();
  saveDraft();
}

/** 入力中のメモと、選んだネタ帳のメモを合わせた量で、目盛りと赤いラインを出す */
function updateGauge() {
  const picked = pickedMemos();
  const chars = memoLength($("memo-text").value) + picked.reduce((n, m) => n + memoLength(m.text), 0);
  const g = memoGauge({ chars, format: $("memo-format").value });
  $("memo-gauge-fill").style.height = `${(g.fill * 100).toFixed(1)}%`;
  $("memo-gauge-line").style.top = `calc(${(g.line * 100).toFixed(1)}% - 1px)`;
  $("memo-gauge").classList.toggle("enough", g.enough);
  $("memo-gauge").setAttribute("aria-valuenow", String(chars));
  $("memo-gauge").setAttribute("aria-valuemax", String(Math.round(g.target * 1.5)));
  $("memo-gauge").setAttribute("aria-valuetext", g.label);
  const status = $("memo-status");
  status.textContent = `${g.label}${picked.length > 0 ? `（ネタ帳から ${picked.length}件を含む）` : ""}`;
  status.className = g.enough ? "ok-text" : "muted";
}

/** 印を付けたネタ帳のメモ（書き直し中のメモは、メモ帳の入力として数えるので除く） */
function pickedMemos() {
  return memos.filter((m) => selected.has(m.path) && m.path !== editing?.path);
}

/** 書き直し中の表示（メモ帳の上の帯と、保存ボタンの名前） */
function renderEditing() {
  const bar = $("memo-editing");
  $("memo-save").textContent = editing ? "書き直しを保存" : "ネタ帳に保存";
  if (!editing) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  bar.hidden = false;
  bar.replaceChildren(...[
    el("div", { class: "row-between" },
      el("strong", {}, `✏️ ${dateLabel(editing.created_at)} のメモを書き直し中`),
      el("button", { class: "secondary", onclick: onEditCancel }, "書き直しをやめる")),
    el("p", { class: "muted" }, "直したら「書き直しを保存」を押してください。同じメモに上書きします（作った日時はそのまま）。"),
    editing.usedBy ? el("p", { class: "warn" }, `このメモは依頼済みです（${editing.usedBy}）。書き直しても、出した依頼の中身は変わりません。`) : null,
  ].filter(Boolean));
}

/** ネタ帳のメモを上のメモ帳に出して、書き直しを始める。入力中の内容があれば確かめてから置き換える */
function startEdit(m) {
  if (typeof m.raw !== "string" || !parseMemoFile(m.raw)) return notice("このメモは形が違うため、アプリでは書き直せません");
  if (editing?.path === m.path) return $("memo-text").focus();
  const current = $("memo-text").value;
  if (current.trim() !== "" && current.trim() !== (editing?.text ?? "").trim()) {
    if (!confirm(`メモ帳に入力中の内容があります。\n${dateLabel(m.created_at)} のメモに置き換えますか？（入力中の内容は消えます）`)) return;
  }
  stopMic();
  editing = m;
  editingPath = null;
  $("memo-text").value = m.text ?? "";
  renderEditing();
  renderList();
  updateGauge();
  saveDraft();
  $("memo-text").scrollIntoView({ behavior: "smooth", block: "center" });
  $("memo-text").focus({ preventScroll: true });
}

function onEditCancel() {
  if (!editing) return;
  if ($("memo-text").value.trim() !== (editing.text ?? "").trim() && !confirm("書き直した内容を捨てて、書き直しをやめますか？（ネタ帳のメモは元のままです）")) return;
  stopMic();
  clearInput();
}

function clearInput() {
  editing = null;
  editingPath = null;
  renderEditing();
  renderList();
  $("memo-text").value = "";
  selected.clear();
  for (const c of document.querySelectorAll("#memo-list input[type=checkbox]")) c.checked = false;
  try {
    localStorage.removeItem(MEMO_DRAFT_KEY);
  } catch {
    // 保存できない環境では消すものもない
  }
  updateGauge();
}

export function onMemoClear() {
  if ($("memo-text").value.trim() === "" && selected.size === 0 && !editing) return;
  if (!confirm(editing ? "入力を消して、書き直しをやめますか？（ネタ帳のメモは元のままです）" : "メモ帳の入力を消しますか？（ネタ帳に保存したメモは消えません）")) return;
  stopMic();
  clearInput();
}

// ---------- 音声入力（ブラウザの音声認識。対応していなければボタンを出さない） ----------

const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
let recognition = null;
let listening = false;

function appendText(text) {
  const t = $("memo-text");
  const piece = text.trim();
  if (piece === "") return;
  const before = t.value;
  t.value = `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${piece}`;
  t.scrollTop = t.scrollHeight;
  onMemoInput();
}

function setMicButton() {
  const b = $("memo-mic");
  b.textContent = listening ? "■ 止める" : "🎤 話す";
  b.classList.toggle("danger", listening);
  b.setAttribute("aria-pressed", listening ? "true" : "false");
  $("memo-interim").hidden = !listening;
  if (listening) $("memo-interim").textContent = "聞いています…";
}

function stopMic() {
  listening = false;
  recognition?.stop();
  setMicButton();
}

export function setupMic() {
  if (!Recognition) return; // ボタンは隠したまま（キーボードのマイクを使う）
  $("memo-mic").hidden = false;
  $("memo-mic").addEventListener("click", () => {
    if (listening) return stopMic();
    if (!recognition) {
      recognition = new Recognition();
      recognition.lang = "ja-JP";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.addEventListener("result", (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) appendText(r[0].transcript);
          else interim += r[0].transcript;
        }
        $("memo-interim").textContent = interim || "聞いています…";
      });
      // 黙ると止まるブラウザがあるので、「止める」を押すまで続ける
      recognition.addEventListener("end", () => {
        if (!listening) return;
        try {
          recognition.start();
        } catch {
          stopMic();
        }
      });
      recognition.addEventListener("error", (e) => {
        if (e.error === "no-speech" || e.error === "aborted") return;
        stopMic();
        notice(e.error === "not-allowed" || e.error === "service-not-allowed"
          ? "マイクが使えません。ブラウザの設定でマイクを許可するか、キーボードのマイクで入力してください"
          : `音声入力が止まりました（${e.error}）。もう一度「🎤 話す」を押すか、キーボードのマイクで入力してください`);
      });
    }
    try {
      recognition.start();
      listening = true;
    } catch {
      listening = false;
    }
    setMicButton();
  });
}

// ---------- ネタ帳（data/memos/） ----------

const dateLabel = (iso) => (iso ? iso.slice(0, 16).replace("T", " ") : "");

/** 読み込んだ内容から、ネタ帳の一覧を作る。どの執筆依頼に使ったかは、依頼の memo_files でたどる */
export async function renderMemos(tree) {
  const files = listTreeDir(tree, MEMO_DIR).filter((e) => e.type === "file" && MEMO_FILE_NAME.test(e.name));
  const writes = listTreeDir(tree, "data/requests").filter((e) => e.type === "file" && /^write-\d+\.txt$/.test(e.name));
  const [texts, reqTexts] = await Promise.all([
    Promise.all(files.map((f) => state.gh.treeText(tree, `${MEMO_DIR}/${f.name}`).catch(() => null))),
    Promise.all(writes.map((f) => state.gh.treeText(tree, `data/requests/${f.name}`).catch(() => null))),
  ]);
  const usage = memoUsage({
    requests: writes.map((f, i) => ({ name: f.name, memo_files: parseWriteRequest(reqTexts[i] ?? "")?.memo_files ?? [] })),
    metas: (state.snapshot?.articles ?? []).map((a) => a.meta),
  });
  memos = files
    .map((f, i) => {
      const u = usage.get(`${MEMO_DIR}/${f.name}`);
      return { path: `${MEMO_DIR}/${f.name}`, raw: texts[i], ...(parseMemoFile(texts[i] ?? "") ?? { created_at: "", text: texts[i] ?? "" }), usedBy: u?.requests[0] ?? null, article: u?.article ?? null, done: u?.done ?? false };
    })
    .sort((a, b) => b.path.localeCompare(a.path));
  for (const p of [...selected]) if (!memos.some((m) => m.path === p)) selected.delete(p);
  // 書き直し中のメモは、読み込み直した中身（raw）に入れ替える。消えていたら書き直しをやめる（入力は残す）
  const editPath = editing?.path ?? editingPath;
  editing = editPath ? memos.find((m) => m.path === editPath) ?? null : null;
  editingPath = null;
  renderEditing();
  renderList();
  updateGauge();
}

function renderList() {
  const unused = memos.filter((m) => !m.usedBy).length;
  $("memo-list").replaceChildren(
    el("h2", {}, `ネタ帳（${memos.length}件${unused > 0 ? `・まだ記事にしていない ${unused}件` : ""}）`),
    memos.length === 0
      ? el("p", { class: "muted" }, "まだありません。上のメモ帳に入れて「ネタ帳に保存」を押すと、ここに残ります。")
      : el("p", { class: "muted" }, "記事に使いたいメモに印を付けると、メモ帳の入力と合わせて1本の記事を依頼できます。"),
    ...memos.filter((m) => !m.done).map(memoCard),
    ...doneSection(memos.filter((m) => m.done)),
  );
}

/** 投稿済みの記事に使ったメモは、一覧の下に畳んでまとめる（消さない。A-41） */
function doneSection(done) {
  if (done.length === 0) return [];
  const open = done.some((m) => selected.has(m.path) || editing?.path === m.path);
  return [el("details", { class: "memo-done", ...(open ? { open: "" } : {}) },
    el("summary", {}, `使い終わったメモ（投稿済み ${done.length}件）`),
    ...done.map(memoCard))];
}

function memoCard(m) {
  const box = el("input", { type: "checkbox" });
  box.checked = selected.has(m.path);
  box.addEventListener("change", () => {
    if (box.checked) selected.add(m.path);
    else selected.delete(m.path);
    updateGauge();
    saveDraft();
  });
  const text = m.text ?? "";
  const short = text.length > 120;
  return el("div", { class: "card memo-card" },
    el("div", { class: "row-between" },
      el("label", { class: "check" }, box, "この記事に使う"),
      el("span", { class: `badge ${m.usedBy ? "published" : "awaiting_approval"}` }, m.done ? "投稿済み" : m.usedBy ? "依頼済み" : "まだ")),
    el("div", { class: "meta" }, `${dateLabel(m.created_at)}${m.updated_at ? `（${dateLabel(m.updated_at)} に書き直し）` : ""} ・ ${memoLength(text).toLocaleString("ja-JP")}字${m.usedBy ? ` ・ 依頼: ${m.usedBy}` : ""}${m.done && m.article ? ` ・ 記事: ${m.article.title}` : ""}`),
    short
      ? el("details", {}, el("summary", { class: "preview" }, `${text.slice(0, 120)}…`), el("p", { class: "preview" }, text))
      : el("p", { class: "preview" }, text),
    el("div", { class: "row" }, editing?.path === m.path
      ? el("span", { class: "badge" }, "上のメモ帳で書き直し中")
      : [el("button", { class: "secondary memo-edit", onclick: () => startEdit(m) }, "書き直す"),
        el("button", { class: "danger memo-delete", onclick: () => deleteMemo(m) }, "削除")]),
  );
}

// ---------- 保存と依頼 ----------

/** ネタ帳のメモを消す（A-42）。出した依頼には本文が入っているので、記事づくりには影響しない */
async function deleteMemo(m) {
  if (!state.gh || !state.snapshot) return notice("先に「設定」で接続してください");
  const head = `${dateLabel(m.created_at)} のメモ（${memoLength(m.text ?? "").toLocaleString("ja-JP")}字）を削除しますか？`;
  const used = m.usedBy ? `\nこのメモは依頼済みです（${m.usedBy}）。依頼と記事はそのまま残ります。` : "";
  if (!confirm(`${head}${used}\nネタ帳からは消えます（GitHub の履歴には残ります）。`)) return;
  try {
    await commitChange({ message: "ネタ帳のメモを削除（アプリ）", watch: [m.path], build: async () => ({ files: [{ path: m.path, delete: true }] }) });
    selected.delete(m.path);
    saveDraft();
    toast("メモを削除しました");
    await reload();
  } catch (e) {
    notice(`削除できませんでした:\n${errorText(e)}`);
  }
}

export async function onMemoSave() {
  const ok = saveDraft();
  if (!state.gh || !state.snapshot) {
    toast(ok ? "この端末に保存しました（ログインするとネタ帳に残せます）" : "保存できませんでした");
    return;
  }
  const button = $("memo-save");
  button.disabled = true;
  toast("保存しています…", 60_000);
  try {
    const was = editing;
    if (was) {
      const content = editMemoFile({ original: was.raw, text: $("memo-text").value, now: new Date() });
      stopMic();
      await commitChange({ message: "ネタ帳のメモを書き直し（アプリ）", watch: [was.path], build: async () => ({ files: [{ path: was.path, content }] }) });
      editing = null;
      renderEditing();
    } else {
      const file = buildMemoFile({ text: $("memo-text").value, now: new Date(), taken: (p) => state.snapshot.tree.has(p) });
      stopMic();
      await commitChange({ message: "ネタ帳にメモを保存（アプリ）", watch: [], build: async () => ({ files: [file] }) });
    }
    $("memo-text").value = "";
    saveDraft();
    updateGauge();
    toast(was ? "メモを書き直しました" : "ネタ帳に保存しました");
    await reload();
  } catch (e) {
    toast("保存できませんでした");
    notice(`保存できませんでした（この端末には残っています）:\n${errorText(e)}`);
  } finally {
    button.disabled = false;
  }
}

export function onMemoRequest() {
  if (!state.gh || !state.snapshot) return notice("先に「設定」で接続してください");
  const format = $("memo-format").value;
  const current = $("memo-text").value.trim();
  const picked = pickedMemos();
  const edit = editing;
  if (current === "" && picked.length === 0) return notice("メモが空です。話したいことを入れるか、ネタ帳のメモに印を付けてください");
  const chars = memoLength(current) + picked.reduce((n, m) => n + memoLength(m.text), 0);
  const g = memoGauge({ chars, format });
  const price = el("input", { type: "text", inputmode: "numeric", autocomplete: "off", placeholder: "空欄なら担当が決める" });
  const extra = el("textarea", { rows: "3", placeholder: "例: タイトルに「失敗」を入れたい。図は少なめ" });
  const ok = el("button", {}, "依頼を保存");
  const d = openDialog(
    el("h2", {}, "メモで記事を依頼"),
    el("div", { class: "big" }, WRITE_FORMATS[format]),
    el("p", { class: g.enough ? "muted" : "warn" }, g.enough ? g.label : `${g.label}。少なくても依頼できます（記事は短めになるか、足りない体験を1回だけ質問します）`),
    el("p", { class: "muted" }, `使うメモ: ${[current && (edit ? "書き直し中のメモ（書き直しも保存します）" : "メモ帳の入力（ネタ帳にも保存します）"), picked.length > 0 && `ネタ帳 ${picked.length}件`].filter(Boolean).join("・")}`),
    format === "free_and_paid" && el("label", {}, "有料記事の価格（円）", price),
    el("label", {}, "追加の要望（任意）", extra),
    el("div", { class: "row" }, ok, el("button", { class: "secondary", onclick: () => d.close() }, "やめる")),
  );
  ok.addEventListener("click", async () => {
    ok.disabled = true;
    ok.textContent = "保存しています…";
    try {
      const now = new Date();
      const memoFile = !current ? null
        : edit ? (current === (edit.text ?? "").trim() ? null : { path: edit.path, content: editMemoFile({ original: edit.raw, text: current, now }) })
        : buildMemoFile({ text: current, now, taken: (p) => state.snapshot.tree.has(p) });
      const used = [...picked.map((m) => ({ path: m.path, text: m.text })), ...(current ? [{ path: edit ? edit.path : memoFile.path, text: current }] : [])];
      const req = buildMemoWriteRequest({ format, priceText: price.value, memos: used, note: extra.value, now });
      stopMic();
      await commitChange({ message: `執筆依頼: メモから（${WRITE_FORMATS[format]}、アプリ）`, watch: memoFile && edit ? [edit.path] : [], build: async () => ({ files: [memoFile, req].filter(Boolean) }) });
      clearInput();
      const ask = `${req.path} の依頼を実行して`;
      openDialog(
        el("h2", {}, "依頼を保存しました"),
        el("p", {}, "Claude Code に、次の文を送ってください。"),
        el("pre", { class: "body" }, ask),
        el("div", { class: "row" },
          el("button", { onclick: () => copy(ask, "依頼文") }, "依頼文をコピー"),
          el("button", { class: "secondary", onclick: () => $("dialog").close() }, "閉じる")),
      );
      reload();
    } catch (e) {
      ok.disabled = false;
      notice(`保存できませんでした:\n${errorText(e)}`);
      d.close();
    }
  });
}
