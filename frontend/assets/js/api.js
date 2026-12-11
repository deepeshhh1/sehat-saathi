/* Central browser API client. JWT is only a bearer credential; the backend is authoritative. */
(()=>{
  "use strict";
  function resolveApiBase() {
    if (typeof window !== "undefined" && window.location) {
      if (document.querySelector('meta[name="sehat-api-mode"]')?.content === "same-origin") return "/api";
      if (window.location.protocol === "https:" || (window.location.port !== "5500" && window.location.port !== "4173")) {
        return "/api";
      }
      const protocol = window.location.protocol || "http:";
      const hostname = window.location.hostname || "127.0.0.1";
      return `${protocol}//${hostname}:8000/api`;
    }
    return "http://127.0.0.1:8000/api";
  }

  const BASE = resolveApiBase();
  const KEY = "sehat-saathi-session-v1";
  let session = (() => {
    try {
      return JSON.parse(sessionStorage.getItem(KEY) || "null");
    } catch {
      return null;
    }
  })();

  async function request(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (session?.token) headers.Authorization = `Bearer ${session.token}`;
    let response;
    try {
      response = await fetch(`${BASE}${path}`, { ...options, headers, cache: "no-store" });
    } catch {
      throw new Error("Unable to reach SEHAT SAATHI. Open runtime.html to check services, then retry.");
    }
    let data;
    try {
      data = await response.json();
    } catch {
      data = { detail: "Unexpected server response" };
    }
    if (response.status === 401 && path === "/auth/login") {
      throw Object.assign(new Error("Invalid email or password"), { status: 401 });
    }
    if (response.status === 401) {
      clear();
      location.hash = "#/login";
      throw new Error("Session expired. Please sign in again.");
    }
    if (!response.ok) {
      const detail = Array.isArray(data.detail) ? data.detail.map(issue => issue.msg).filter(Boolean).join(" · ") : data.detail;
      throw Object.assign(new Error(detail || "Request failed"), { status: response.status });
    }
    return data;
  }

  function save(token, user) {
    session = { token, user };
    sessionStorage.setItem(KEY, JSON.stringify(session));
    return session;
  }

  function clear() {
    session = null;
    sessionStorage.removeItem(KEY);
  }

  window.SehatSaathiAPI = Object.freeze({
    request,
    get BASE_URL() { return BASE; },
    get session() { return session; },
    login: async (email, password) => {
      const x = await request("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      save(x.access_token, x.user);
      return save(x.access_token, await request("/auth/me"));
    },
    logout: async () => {
      // Clear the local session first so navigation to #/login is instant
      // even when the API is cold; the backend call is best-effort.
      const token = session?.token;
      clear();
      if (token) {
        try {
          await fetch(`${BASE}/auth/logout`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            cache: "no-store"
          });
        } catch { /* session already cleared locally */ }
      }
    },
    me: () => request("/auth/me")
  });
})();
