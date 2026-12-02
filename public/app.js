/* Ammora Pad — vanilla JS frontend. No keys, no signing. Wallet connect is
   only used to prefill addresses and check the network (GIWA Sepolia 91342). */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a && a.length > 12 ? a.slice(0, 6) + "…" + a.slice(-4) : a || "—");
const GIWA_CHAIN_ID = 91342;

async function api(path, opts) {
  const r = await fetch(path, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

/* --- wallet (MetaMask only, address + network check) --- */
let account = null;
async function connectWallet() {
  const eth = window.ethereum;
  if (!eth) { alert("MetaMask not found — install it to connect."); return; }
  const accounts = await eth.request({ method: "eth_requestAccounts" });
  account = accounts[0];
  const chainHex = await eth.request({ method: "eth_chainId" });
  const chainId = parseInt(chainHex, 16);
  $("wallet-line").innerHTML = `Connected: <b>${esc(short(account))}</b><br>Network: ${chainId === GIWA_CHAIN_ID ? "GIWA Sepolia ✓" : `<b>wrong chain (${chainId})</b> — <a href="#" id="switch-net">switch to GIWA Sepolia</a>`}`;
  $("connect-btn").textContent = short(account);
  for (const id of ["f-owner", "f-leftover"]) if (!$("f-" + id.slice(2)).value) $("f-" + id.slice(2)).value = account;
  const sw = $("switch-net");
  if (sw) sw.onclick = async (e) => {
    e.preventDefault();
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x16456" }] });
    } catch (err) {
      if (err.code === 4902) {
        await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: "0x16456", chainName: "GIWA Sepolia", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://sepolia-rpc.giwa.io"], blockExplorerUrls: ["https://sepolia-explorer.giwa.io"] }] });
      } else { alert("Could not switch network: " + (err.message || err)); }
    }
    connectWallet();
  };
}
$("connect-btn").onclick = connectWallet;
if (window.ethereum) {
  window.ethereum.on?.("accountsChanged", (accs) => { account = accs[0] || null; if (account) connectWallet(); });
  window.ethereum.on?.("chainChanged", () => { if (account) connectWallet(); });
}

/* --- deployment + tAMM market --- */
(async () => {
  try {
    const d = await api("/api/deployment");
    $("deploy-card").innerHTML = `<h3>Deployment</h3>
      <p>Slot <b>${esc(d.slot)}</b> · protocol v${esc(d.protocolVersion)}<br>
      ${esc(d.runtimeContractsVerified)} runtime contracts verified<br>
      Block <b>${esc(d.blockNumber)}</b> · ${esc(d.chainName)}</p>`;
  } catch (e) { $("deploy-card").innerHTML = `<h3>Deployment</h3><p class="err">${esc(e.message)}</p>`; }
  try {
    const t = await api("/api/tamm");
    $("tamm-card").innerHTML = `<h3>$tAMM · live market</h3>
      <p>0.001 WETH → <b>${esc(t.quote.outHuman)}</b><br>
      Pool <a href="https://sepolia-explorer.giwa.io/address/${esc(t.pool)}" target="_blank" rel="noreferrer">${esc(short(t.pool))}</a> · graduated<br>
      Supply ${esc((BigInt(t.token.totalSupply) / 1000000n).toString())} tAMM</p>`;
  } catch (e) { $("tamm-card").innerHTML = `<h3>$tAMM · live market</h3><p class="err">${esc(e.message)}</p>`; }
})();

/* --- templates --- */
let templates = [];
(async () => {
  try {
    const data = await api("/api/configs");
    templates = data.configs;
    const sel = $("f-template");
    sel.innerHTML = templates.filter((t) => t.enabled).map((t) =>
      `<option value="${esc(t.configId)}">#${esc(t.configId)} — ${t.migrationMode === 0 ? "concentrated" : "compounding"} graduation · threshold ${esc(t.migrationQuoteThreshold)} raw</option>`).join("");
    $("templates").innerHTML = `<table><thead><tr><th>ID</th><th>Status</th><th>Mode</th><th>Decimals</th><th>Grad. threshold (raw)</th><th>Total supply (raw)</th><th>Hash</th></tr></thead><tbody>${
      templates.map((t) => `<tr><td>#${esc(t.configId)}</td><td>${t.enabled ? "enabled" : "disabled"}</td><td>${t.migrationMode === 0 ? "concentrated" : "compounding"}</td><td>${esc(t.tokenDecimals)}</td><td>${esc(t.migrationQuoteThreshold)}</td><td>${esc(t.totalSupply)}</td><td><code>${esc(short(t.configHash))}</code></td></tr>`).join("")
    }</tbody></table>`;
  } catch (e) { $("templates").innerHTML = `<p class="err">${esc(e.message)}</p>`; }
})();

/* --- author / preview --- */
$("author-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const out = $("preview-result");
  $("author-status").textContent = "Previewing…";
  out.hidden = true;
  const body = {
    templateId: $("f-template").value,
    saleSupplyRaw: $("f-supply").value.trim(),
    quoteThresholdRaw: $("f-threshold").value.trim(),
    configOwner: $("f-owner").value.trim(),
    partnerRecipient: $("f-partner").value.trim(),
    liquidityPartner: $("f-lp").value.trim(),
    leftoverReceiver: $("f-leftover").value.trim(),
  };
  try {
    const p = await api("/api/preview-config", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const ec = p.economics;
    const seg = p.curve[0];
    out.innerHTML = `<h3>Preview — ${esc($("f-name").value)} (${esc($("f-symbol").value)})</h3>
      <p class="muted">Template #${esc(p.templateId)} · block ${esc(p.blockNumber)} · review hash <code>${esc(p.reviewHash)}</code></p>
      <table><tbody>
        <tr><td>Sale allocation</td><td><b>${esc(ec.saleAllocationRaw)}</b> raw base</td></tr>
        <tr><td>Graduation base reserve</td><td>${esc(ec.grossMigrationBaseRaw)} raw</td></tr>
        <tr><td>Graduation quote reserve</td><td>${esc(ec.grossMigrationQuoteRaw)} raw WETH</td></tr>
        <tr><td>Migration quote fee</td><td>${esc(ec.migrationQuoteFeeRaw)} raw</td></tr>
        <tr><td>Total supply</td><td><b>${esc(ec.totalSupplyRaw)}</b> raw</td></tr>
        <tr><td>Curve segment</td><td>sqrt ${esc(seg.lowerSqrtPrice)} → ${esc(seg.upperSqrtPrice)} · liquidity ${esc(seg.liquidity)}</td></tr>
        <tr><td>Cliff fee / creator share</td><td>${esc(p.config.cliffFeeBps)} bps / ${esc(p.config.creatorShareOfNonProtocolBps)} bps</td></tr>
        <tr><td>Migration mode</td><td>${p.config.migrationMode === 0 ? "concentrated" : "compounding"}</td></tr>
      </tbody></table>
      <p><b>Create calldata</b> (${esc(String((p.transaction.data.length - 2) / 2))} bytes → registry <code>${esc(short(p.transaction.to))}</code>)</p>
      <pre>${esc(p.transaction.data.slice(0, 200))}…</pre>
      <p>
        <button class="btn" id="copy-calldata">Copy full calldata</button>
        <button class="btn" id="copy-review">Copy review hash</button>
        <button class="btn primary" id="create-btn" disabled title="Preview only — creation happens from your wallet after review">Create on-chain (preview only)</button>
      </p>
      <p class="muted">${esc(p.note)}</p>`;
    out.hidden = false;
    $("author-status").textContent = "Preview ready — nothing was sent.";
    $("copy-calldata").onclick = () => navigator.clipboard.writeText(p.transaction.data);
    $("copy-review").onclick = () => navigator.clipboard.writeText(p.reviewHash);
  } catch (err) {
    out.innerHTML = `<p class="err">Preview failed: ${esc(err.message)}</p>`;
    out.hidden = false;
    $("author-status").textContent = "";
  }
});

/* --- curve quote --- */
$("quote-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const out = $("quote-result");
  out.hidden = true;
  try {
    const q = await api("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      curve: $("q-curve").value.trim(), direction: $("q-dir").value, amountInRaw: $("q-amount").value.trim() }) });
    const st = q.state;
    out.innerHTML = `<h3>Quote — ${esc(q.direction)} ${esc($("q-amount").value)} raw</h3>
      <table><tbody>
        <tr><td>Curve status</td><td>${st.status === 1 ? "active" : "not active (" + esc(String(st.status)) + ")"}</td></tr>
        <tr><td>Base token</td><td><code>${esc(st.baseToken)}</code></td></tr>
        <tr><td>Quote token</td><td><code>${esc(st.quoteToken)}</code></td></tr>
        <tr><td>Amount out</td><td><b>${q.quote ? esc(String(q.quote.amountOut)) : "—"}</b> raw</td></tr>
        <tr><td>Block</td><td>${esc(q.blockNumber)}</td></tr>
      </tbody></table>
      <p class="muted">${esc(q.note)}</p>`;
    out.hidden = false;
  } catch (err) {
    out.innerHTML = `<p class="err">Quote failed: ${esc(err.message)}</p>`;
    out.hidden = false;
  }
});
