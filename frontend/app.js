/* =====================================================================
 *  Frontend Vanilla JS — Rekrutmen & Seleksi Panitia Kampus
 *  Semua request lewat Nginx (/api/...) secara asinkron dengan fetch().
 * ===================================================================== */
const API = "/api";
const DEMO = new URLSearchParams(location.search).has("demo");
const state = { divisions: [], candidates: [] };

/* ---------------- util ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function colorFor(id) {
  // Warna konsisten per container ID -> mudah membedakan replika
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h}, 62%, 45%)`;
}

function fmtDate(iso) {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
}

function toast(message, type = "info", sub = "") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `${esc(message)}${sub ? `<small>${esc(sub)}</small>` : ""}`;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

/* ---------------- badge "Dilayani oleh" ---------------- */
const trail = [];
function trackContainer(id) {
  if (!id) return;
  $("#lbContainer").textContent = id;
  $("#lbDot").style.background = colorFor(id);
  trail.push(id);
  if (trail.length > 12) trail.shift();
  $("#lbTrail").innerHTML = trail
    .map((t) => `<i title="${esc(t)}" style="background:${colorFor(t)}"></i>`)
    .join("");
}

/* ---------------- fetch wrapper ---------------- */
async function api(path, { method = "GET", body } = {}) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(API + path, opts);
  } catch (e) {
    throw { status: 0, message: "Tidak dapat terhubung ke server" };
  }
  const handledBy = res.headers.get("X-Handled-By");
  trackContainer(handledBy);
  let json = {};
  try { json = await res.json(); } catch (_) { /* 502 dari Nginx dsb. */ }
  if (!res.ok) {
    throw { status: res.status, message: json.error || `HTTP ${res.status}`, details: json.details || {}, handledBy };
  }
  return { data: json.data, handledBy, status: res.status };
}

function showError(err) {
  toast(err.message || "Terjadi kesalahan", "error",
        `HTTP ${err.status}${err.handledBy ? " · " + err.handledBy : ""}`);
}

/* ---------------- tabs ---------------- */
$$(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    $$(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    $$(".panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${btn.dataset.tab}`));
  })
);

/* ---------------- loaders ---------------- */
async function loadStats() {
  const { data } = await api("/stats");
  $("[data-key=total]").textContent = data.total;
  for (const [status, n] of Object.entries(data.by_status)) {
    const el = $(`[data-key="${status}"]`);
    if (el) el.textContent = n;
  }
}

async function loadDivisions() {
  const { data } = await api("/divisions");
  state.divisions = data;

  const options = data.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join("");
  $$(".division-select").forEach((s) => {
    const prev = s.value;
    s.innerHTML = `<option value="">— pilih divisi —</option>${options}`;
    s.value = prev;
  });
  const filter = $("#filterDivision");
  const prevFilter = filter.value;
  filter.innerHTML = `<option value="">Semua divisi</option>${options}`;
  filter.value = prevFilter;

  $("#divisionGrid").innerHTML = data.map((d) => {
    const pct = Math.min(100, Math.round((d.accepted / d.quota) * 100));
    return `
      <div class="division-card">
        <h3>${esc(d.name)}</h3>
        <p>${esc(d.description) || "—"}</p>
        <div class="bar"><span style="width:${pct}%"></span></div>
        <div class="division-meta">
          <span>Lulus ${d.accepted}/${d.quota} · sisa ${d.remaining_quota}</span>
          <span>${d.applicants} pendaftar</span>
        </div>
        <div><button class="btn sm danger" data-del-division="${d.id}" ${d.applicants ? "disabled title='Masih ada pendaftar'" : ""}>Hapus</button></div>
      </div>`;
  }).join("");
}

async function loadCandidates() {
  const params = new URLSearchParams();
  if ($("#filterQ").value.trim()) params.set("q", $("#filterQ").value.trim());
  if ($("#filterDivision").value) params.set("division_id", $("#filterDivision").value);
  if ($("#filterStatus").value) params.set("status", $("#filterStatus").value);
  params.set("limit", "200");

  const { data } = await api(`/candidates?${params}`);
  state.candidates = data.items;
  const rows = data.items.map((c) => {
    const final = c.status === "Lulus" || c.status === "Tidak Lulus";
    const score = c.score_total != null
      ? `<strong>${c.score_total}</strong><span class="sub">W ${c.score_interview} · P ${c.score_portfolio}</span>`
      : `<span class="muted">—</span>`;
    return `
      <tr>
        <td>${c.id}</td>
        <td><strong>${esc(c.name)}</strong><span class="sub">${esc(c.nim)} · ${esc(c.email)}</span></td>
        <td>${esc(c.division_name)}</td>
        <td><a href="${esc(c.portfolio_url)}" target="_blank" rel="noopener noreferrer">Lihat ↗</a></td>
        <td>${score}</td>
        <td><span class="pill st-${c.status.replace(" ", "-")}">${esc(c.status)}</span></td>
        <td>
          <div class="actions">
            <button class="btn sm" data-act="detail" data-id="${c.id}">Detail</button>
            ${!final ? `<button class="btn sm warn" data-act="score" data-id="${c.id}">Nilai</button>` : ""}
            ${c.status === "Dinilai" ? `<button class="btn sm ok" data-act="lulus" data-id="${c.id}">Lulus</button>` : ""}
            ${!final ? `<button class="btn sm danger" data-act="gagal" data-id="${c.id}">Tidak Lulus</button>` : ""}
            <button class="btn sm danger" data-act="delete" data-id="${c.id}" title="Hapus">🗑</button>
          </div>
        </td>
      </tr>`;
  }).join("");
  $("#candidateRows").innerHTML = rows || `<tr><td colspan="7" class="empty">Belum ada kandidat yang cocok.</td></tr>`;
  $("#candidateCount").textContent = `Menampilkan ${data.items.length} dari ${data.total} kandidat`;
}

async function refreshAll() {
  try {
    await loadDivisions();
    await Promise.all([loadCandidates(), loadStats()]);
  } catch (err) { showError(err); }
}

/* ---------------- form helpers ---------------- */
function clearErrors(form) {
  $$(".field-error", form).forEach((e) => e.remove());
  $$(".invalid", form).forEach((e) => e.classList.remove("invalid"));
}

function showFieldErrors(form, details) {
  for (const [field, msg] of Object.entries(details || {})) {
    const input = form.elements[field];
    if (!input) continue;
    input.classList.add("invalid");
    const span = document.createElement("span");
    span.className = "field-error";
    span.textContent = msg;
    input.insertAdjacentElement("afterend", span);
  }
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

/* ---------------- register ---------------- */
$("#registerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  clearErrors(form);
  try {
    const { data, handledBy } = await api("/register", { method: "POST", body: formData(form) });
    toast(`Pendaftaran ${data.name} berhasil (divisi ${data.division_name})`, "success", `201 Created · ${handledBy}`);
    form.reset();
    refreshAll();
  } catch (err) {
    showFieldErrors(form, err.details);
    showError(err);
  }
});
$("#registerForm").addEventListener("reset", (e) => clearErrors(e.target));

/* ---------------- divisions ---------------- */
$("#divisionForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  clearErrors(form);
  try {
    const body = formData(form);
    body.quota = Number(body.quota);
    await api("/divisions", { method: "POST", body });
    toast("Divisi ditambahkan", "success");
    form.reset();
    refreshAll();
  } catch (err) {
    showFieldErrors(form, err.details);
    showError(err);
  }
});

$("#divisionGrid").addEventListener("click", async (e) => {
  const id = e.target.dataset.delDivision;
  if (!id || !confirm("Hapus divisi ini?")) return;
  try {
    await api(`/divisions/${id}`, { method: "DELETE" });
    toast("Divisi dihapus", "success");
    refreshAll();
  } catch (err) { showError(err); }
});

/* ---------------- table actions ---------------- */
$("#candidateRows").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const act = btn.dataset.act;
  try {
    if (act === "detail") return openDetail(id);
    if (act === "score") return openScore(id);
    if (act === "lulus") return decide(id, "Lulus");
    if (act === "gagal") return decide(id, "Tidak Lulus");
    if (act === "delete") {
      if (!DEMO && !confirm(`Hapus kandidat #${id}?`)) return;
      const { handledBy } = await api(`/candidates/${id}`, { method: "DELETE" });
      toast(`Kandidat #${id} dihapus`, "success", handledBy);
      refreshAll();
    }
  } catch (err) { showError(err); }
});

async function decide(id, status) {
  const note = DEMO ? "Keputusan tim seleksi (demo)" : prompt(`Catatan keputusan "${status}" (opsional):`, "");
  if (note === null) return;
  try {
    const { data, handledBy } = await api(`/candidates/${id}/status`, {
      method: "PUT", body: { status, note, evaluator: "Tim Seleksi" },
    });
    toast(`${data.name} → ${data.status}`, "success", handledBy);
    refreshAll();
  } catch (err) { showError(err); }
}

/* ---------------- modal ---------------- */
function openModal(html) {
  $("#modalBody").innerHTML = html;
  $("#modal").hidden = false;
}
function closeModal() { $("#modal").hidden = true; }
$("#modalClose").addEventListener("click", closeModal);
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

async function openDetail(id) {
  const { data: c } = await api(`/candidates/${id}`);
  const history = c.history.map((h) => `
    <li><strong>${esc(h.from_status || "—")} → ${esc(h.to_status)}</strong>
      ${h.note ? `· ${esc(h.note)}` : ""}<br/>
      <span class="muted">${fmtDate(h.created_at)} · oleh ${esc(h.actor || "-")} ·
      container <code style="color:${colorFor(h.handled_by)}">${esc(h.handled_by)}</code></span></li>`).join("");

  openModal(`
    <h2>${esc(c.name)} <span class="pill st-${c.status.replace(" ", "-")}">${esc(c.status)}</span></h2>
    <dl class="detail-grid">
      <dt>NIM</dt><dd>${esc(c.nim)}</dd>
      <dt>Email</dt><dd>${esc(c.email)}</dd>
      <dt>No. HP</dt><dd>${esc(c.phone) || "-"}</dd>
      <dt>Divisi</dt><dd>${esc(c.division_name)}</dd>
      <dt>Portofolio</dt><dd><a href="${esc(c.portfolio_url)}" target="_blank" rel="noopener noreferrer">${esc(c.portfolio_url)}</a></dd>
      <dt>Motivasi</dt><dd>${esc(c.motivation)}</dd>
      <dt>Nilai</dt><dd>${c.score_total != null
        ? `${c.score_total} (wawancara ${c.score_interview}, portofolio ${c.score_portfolio}) — ${esc(c.recommendation)}`
        : "Belum dinilai"}</dd>
      ${c.evaluator ? `<dt>Penilai</dt><dd>${esc(c.evaluator)}${c.notes ? ` — ${esc(c.notes)}` : ""}</dd>` : ""}
    </dl>
    <h3>Riwayat Status</h3>
    <ul class="timeline">${history}</ul>
    ${c.status === "Terdaftar" ? `<div class="form-actions"><button class="btn" id="btnEdit">Edit Data Pendaftar</button></div>` : ""}
  `);
  const editBtn = $("#btnEdit");
  if (editBtn) editBtn.addEventListener("click", () => openEdit(c));
}

function openEdit(c) {
  const options = state.divisions
    .map((d) => `<option value="${d.id}" ${d.id === c.division_id ? "selected" : ""}>${esc(d.name)}</option>`).join("");
  openModal(`
    <h2>Edit Data — ${esc(c.name)}</h2>
    <p class="muted small">Data hanya dapat dikoreksi selama status masih <em>Terdaftar</em>.</p>
    <form id="editForm" novalidate>
      <div class="grid2">
        <label>Nama lengkap<input name="name" value="${esc(c.name)}" /></label>
        <label>NIM<input name="nim" value="${esc(c.nim)}" /></label>
        <label>Email<input name="email" value="${esc(c.email)}" /></label>
        <label>No. HP<input name="phone" value="${esc(c.phone)}" /></label>
      </div>
      <label>Divisi<select name="division_id">${options}</select></label>
      <label>Tautan portofolio<input name="portfolio_url" value="${esc(c.portfolio_url)}" /></label>
      <label>Motivasi<textarea name="motivation" rows="3">${esc(c.motivation)}</textarea></label>
      <div class="form-actions"><button class="btn primary" type="submit">Simpan Perubahan</button></div>
    </form>`);
  $("#editForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    clearErrors(e.target);
    try {
      const { handledBy } = await api(`/candidates/${c.id}`, { method: "PUT", body: formData(e.target) });
      toast("Data pendaftar diperbarui", "success", `PUT · ${handledBy}`);
      closeModal();
      refreshAll();
    } catch (err) { showFieldErrors(e.target, err.details); showError(err); }
  });
}

async function openScore(id) {
  const { data: c } = await api(`/candidates/${id}`);
  openModal(`
    <h2>Penilaian — ${esc(c.name)}</h2>
    <p class="muted small">Divisi ${esc(c.division_name)} · Bobot: wawancara 60%, portofolio 40% · passing grade 70</p>
    <form id="scoreForm" novalidate>
      <div class="grid2">
        <label>Nilai wawancara (0–100)<input name="score_interview" type="number" min="0" max="100" step="0.5" value="${c.score_interview ?? ""}" /></label>
        <label>Nilai portofolio (0–100)<input name="score_portfolio" type="number" min="0" max="100" step="0.5" value="${c.score_portfolio ?? ""}" /></label>
      </div>
      <div class="score-preview" id="scorePreview">Total: —</div>
      <label>Nama penilai<input name="evaluator" value="${esc(c.evaluator || "")}" placeholder="mis. Tim Seleksi A" /></label>
      <label>Catatan<textarea name="notes" rows="3">${esc(c.notes || "")}</textarea></label>
      <div class="form-actions"><button class="btn primary" type="submit">Simpan Nilai</button></div>
    </form>`);
  const form = $("#scoreForm");
  const preview = () => {
    const w = parseFloat(form.score_interview.value), p = parseFloat(form.score_portfolio.value);
    if (Number.isNaN(w) || Number.isNaN(p)) { $("#scorePreview").textContent = "Total: —"; return; }
    const total = Math.round((0.6 * w + 0.4 * p) * 100) / 100;
    $("#scorePreview").innerHTML = `Total: <strong>${total}</strong> — ${total >= 70 ? "✅ direkomendasikan lulus" : "⚠️ di bawah passing grade"}`;
  };
  form.addEventListener("input", preview);
  preview();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearErrors(form);
    const body = formData(form);
    body.score_interview = body.score_interview === "" ? null : Number(body.score_interview);
    body.score_portfolio = body.score_portfolio === "" ? null : Number(body.score_portfolio);
    try {
      const { data, handledBy } = await api(`/candidates/${id}/score`, { method: "PUT", body });
      toast(`${data.name} dinilai: ${data.score_total}`, "success", handledBy);
      closeModal();
      refreshAll();
    } catch (err) { showFieldErrors(form, err.details); showError(err); }
  });
}

/* ---------------- filters ---------------- */
let searchTimer;
$("#filterQ").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadCandidates().catch(showError), 300);
});
$("#filterDivision").addEventListener("change", () => loadCandidates().catch(showError));
$("#filterStatus").addEventListener("change", () => loadCandidates().catch(showError));
$("#btnRefresh").addEventListener("click", refreshAll);

/* ---------------- uji load balancer ---------------- */
$("#btnLbTest").addEventListener("click", async () => {
  const n = Number($("#lbCount").value);
  const btn = $("#btnLbTest");
  btn.disabled = true;
  const counts = {};
  const seq = [];
  $("#lbSequence").innerHTML = "";
  for (let i = 0; i < n; i++) {
    try {
      // cache: no-store agar setiap request benar-benar sampai ke Nginx
      const res = await fetch(`${API}/health?i=${i}`, { cache: "no-store" });
      const id = res.headers.get("X-Handled-By") || "unknown";
      counts[id] = (counts[id] || 0) + 1;
      seq.push(id);
      trackContainer(id);
    } catch (_) {
      counts.error = (counts.error || 0) + 1;
      seq.push("error");
    }
    renderLb(counts, seq, n);
  }
  btn.disabled = false;
  toast(`Uji selesai: ${Object.keys(counts).length} container berbeda melayani ${n} request`, "success");
});

function renderLb(counts, seq, n) {
  const ids = Object.keys(counts);
  const letters = Object.fromEntries(ids.map((id, i) => [id, String.fromCharCode(65 + i)]));
  $("#lbResult").innerHTML = ids.map((id) => {
    const pct = Math.round((counts[id] / n) * 100);
    return `<div class="lb-row">
      <code style="color:${colorFor(id)}">${letters[id]} · ${esc(id)}</code>
      <div class="bar"><span style="width:${pct}%;background:${colorFor(id)}"></span></div>
      <span>${counts[id]} req</span></div>`;
  }).join("");
  $("#lbSequence").innerHTML = seq
    .map((id) => `<span title="${esc(id)}" style="background:${colorFor(id)}">${letters[id]}</span>`)
    .join("");
}

/* ---------------- mode demo otomatis (?demo=1) untuk rekaman video ---------------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function caption(text) {
  let el = $("#demoCaption");
  if (!el) {
    el = document.createElement("div");
    el.id = "demoCaption";
    el.className = "demo-caption";
    document.body.appendChild(el);
  }
  el.textContent = text;
}

async function typeInto(input, text) {
  input.focus();
  input.value = "";
  for (const ch of text) {
    input.value += ch;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(30);
  }
}

function openTab(name) { $(`.tab[data-tab="${name}"]`).click(); }

async function waitFor(fn, timeout = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = fn();
    if (v) return v;
    await sleep(200);
  }
  return null;
}

async function runAutoDemo() {
  await waitFor(() => state.divisions.length);
  caption("Demo UI: setiap aksi dikirim lewat fetch() → Nginx → replika backend (lihat badge kanan atas)");
  await sleep(3500);

  openTab("daftar");
  caption("1 · Validasi input: form dikirim kosong → backend menolak dengan HTTP 400");
  await sleep(1800);
  $("#registerForm").requestSubmit();
  await sleep(3500);

  caption("2 · Pendaftaran calon panitia + tautan portofolio → POST /register (HTTP 201)");
  const f = $("#registerForm");
  const nim = "1101" + String(Date.now()).slice(-6);
  await typeInto(f.elements.name, "Nadya Putri Lestari");
  await typeInto(f.elements.nim, nim);
  await typeInto(f.elements.email, `nadya.${nim}@student.telkomuniversity.ac.id`);
  await typeInto(f.elements.phone, "081234567890");
  f.elements.division_id.value = String((state.divisions[1] || state.divisions[0]).id);
  await typeInto(f.elements.portfolio_url, "https://behance.net/nadyaputri");
  await typeInto(f.elements.motivation, "Ingin belajar mengelola publikasi acara kampus skala besar.");
  await sleep(900);
  f.requestSubmit();
  await sleep(2500);

  openTab("seleksi");
  const c = await waitFor(() => state.candidates.find((x) => x.nim === nim));
  if (!c) { caption("Kandidat demo tidak ditemukan"); return; }
  caption("Kandidat baru berstatus Terdaftar");
  await sleep(2500);

  caption("3 · Tim seleksi memberi nilai → PUT /candidates/{id}/score → status Dinilai");
  await openScore(c.id);
  const sf = await waitFor(() => $("#scoreForm"));
  await typeInto(sf.elements.score_interview, "88");
  await typeInto(sf.elements.score_portfolio, "82");
  await typeInto(sf.elements.evaluator, "Tim Seleksi A");
  await typeInto(sf.elements.notes, "Komunikatif, portofolio rapi.");
  await sleep(1500);
  sf.requestSubmit();
  await sleep(2500);

  caption("4 · Keputusan akhir → PUT /candidates/{id}/status → Lulus (kuota divisi dicek)");
  await decide(c.id, "Lulus");
  await sleep(2500);

  caption("5 · Riwayat status: tiap langkah workflow diproses container backend yang berbeda");
  await openDetail(c.id);
  await sleep(7000);
  closeModal();

  caption("6 · Aturan workflow: kandidat yang belum dinilai tidak bisa langsung Lulus → HTTP 409");
  const nim2 = "1101" + String(Date.now() + 7).slice(-6);
  const { data: c2 } = await api("/register", { method: "POST", body: {
    name: "Rizky Pratama", nim: nim2, email: `rizky.${nim2}@student.telkomuniversity.ac.id`,
    division_id: state.divisions[0].id, portfolio_url: "https://github.com/rizkypratama",
    motivation: "Ingin membantu divisi acara dan belajar kerja tim.",
  } });
  await refreshAll();
  await sleep(1500);
  try {
    await api(`/candidates/${c2.id}/status`, { method: "PUT", body: { status: "Lulus" } });
  } catch (err) { showError(err); }
  await sleep(3500);

  caption("7 · Hapus kandidat → DELETE /candidates/{id}");
  const delBtn = $(`button[data-act="delete"][data-id="${c2.id}"]`);
  if (delBtn) delBtn.click();
  await sleep(3000);

  openTab("divisi");
  caption("8 · Relasi divisi ↔ kandidat: jumlah pendaftar, yang lulus, dan sisa kuota per divisi");
  await sleep(4500);

  openTab("lb");
  caption("9 · Uji Nginx Round Robin: 30 request → dihitung dari header X-Handled-By");
  await sleep(1200);
  $("#btnLbTest").click();
  await sleep(800);
  await waitFor(() => !$("#btnLbTest").disabled, 20000);
  await sleep(3500);
  caption("✔ Demo UI selesai");
}

/* ---------------- start ---------------- */
refreshAll().then(() => { if (DEMO) runAutoDemo(); });
