/* Read-only readiness UI. Speaker stream and verified arrival are separate. */
(() => {
  const esc = v => String(v ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  let current = null;
  async function poll() {
    try {
      const response = await fetch("/runtime/status", { cache: "no-store" });
      if (!response.ok) return;
      const state = await response.json();
      const fresh = state.updated_at && Date.now() / 1000 - state.updated_at < 15;
      current = { ...state, running: !!state.running && !!fresh };
      const root = document.getElementById("runtime-services");
      if (root) {
        const names = {database:"Database",backend:"Backend",frontend:"Application",proxy:"AASPAS proxy",session:"OPD session",challenge:"Fresh challenge",beacon:"Speaker beacon"};
        root.innerHTML = Object.entries(names).map(([key, title]) => {
          const status = current.running ? state.services?.[key]?.status || "WAITING" : "STOPPED";
          const ok = ["READY", "ACTIVE"].includes(status);
          const pid = current.running ? state.services?.[key]?.pid : null;
          const restarts = current.running ? state.services?.[key]?.restart_count : null;
          const errMsg = state.services?.[key]?.error;
          const msg = state.services?.[key]?.message || errMsg;
          return `<article class="runtime-service"><span class="runtime-light ${ok ? "ready" : "waiting"}"></span><h3>${title}</h3><b>${esc(status)}</b>${pid ? `<div style="font-size:11px;color:var(--muted,#64748b);margin-top:2px">PID: ${esc(pid)}${restarts ? ` · Restarts: ${esc(restarts)}` : ""}</div>` : ""}${msg ? `<p style="margin-top:4px;font-size:11.5px">${esc(msg)}</p>` : ""}</article>`;
        }).join("") + `<article class="runtime-service"><span class="runtime-light ${current.running && state.phone === "VERIFIED" ? "ready" : "waiting"}"></span><h3>Phone arrival</h3><b>${current.running ? esc(state.phone || "WAITING") : "WAITING"}</b></article>`;
        document.getElementById("runtime-summary").textContent = current.running ? state.message : state.error || "Runtime stopped. Double-click START_DEMO.bat.";
        document.getElementById("runtime-addresses").innerHTML = (state.lan_addresses || []).map(ip => `<a class="runtime-address" href="http://${esc(ip)}:${state.ports?.frontend || 5500}/#/login">http://${esc(ip)}:${state.ports?.frontend || 5500}/#/login</a>`).join("") || "Wi-Fi IP unavailable. Run ipconfig on laptop.";
      }
      const badge = document.getElementById("runtime-beacon-status");
      if (badge) {
        badge.textContent = state.services?.beacon?.status === "DISABLED" ? "Silent mode · Speaker beacon disabled" : current.running && state.services?.beacon?.status === "ACTIVE" ? "Speaker beacon active" : "Speaker beacon unavailable · Check setup";
        badge.classList.toggle("ready", !!(current.running && state.services?.beacon?.status === "ACTIVE"));
      }
    } catch { current = null; }
  }
  window.SehatSutraRuntime = { last: () => current };
  if (location.hostname.endsWith(".vercel.app")) {
    const summary = document.getElementById("runtime-summary");
    if (summary) summary.textContent = "Hardware readiness is available in the local clinic runtime.";
  } else if (document.getElementById("runtime-summary") || document.getElementById("runtime-beacon-status")) {
    poll();
    setInterval(poll, 3000);
  }
})();
