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

  let sessionVersion = 0;

  async function send(path, options, token) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(`${BASE}${path}`, { ...options, headers, cache: "no-store" });
    } catch {
      throw new Error("Unable to reach SEHAT SAATHI. Open runtime.html to check services, then retry.");
    }
    if (response.status === 204) return null;
    let data;
    try {
      data = await response.json();
    } catch {
      if (response.ok) {
        throw Object.assign(new Error("Unexpected server response"), { status: response.status });
      }
      data = { detail: "Unexpected server response" };
    }
    if (response.status === 401 && path === "/auth/login") {
      throw Object.assign(new Error("Invalid email or password"), { status: 401 });
    }
    if (response.status === 401) {
      throw Object.assign(new Error("Session expired. Please sign in again."), { status: 401 });
    }
    if (!response.ok) {
      const detail = Array.isArray(data?.detail) ? data.detail.map(issue => issue?.msg).filter(Boolean).join(" · ") : data?.detail;
      throw Object.assign(new Error(detail || "Request failed"), { status: response.status });
    }
    return data;
  }

  async function request(path, options = {}) {
    const owner = session;
    try {
      const data = await send(path, options, owner?.token);
      if (owner !== session) throw new Error("Session changed. Please retry.");
      return data;
    } catch (error) {
      // A delayed response from an old account must not log out a new one.
      if (error.status === 401 && path !== "/auth/login" && owner && owner === session) {
        clear();
        location.hash = "#/login";
      }
      throw error;
    }
  }

  function save(token, user) {
    const next = { token, user };
    sessionStorage.setItem(KEY, JSON.stringify(next));
    session = next;
    return session;
  }

  function clear() {
    sessionVersion += 1;
    session = null;
    sessionStorage.removeItem(KEY);
  }

  window.SehatSaathiAPI = Object.freeze({
    request,
    get BASE_URL() { return BASE; },
    get session() { return session; },
    login: async (email, password) => {
      const attempt = ++sessionVersion;
      const x = await send("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }, null);
      if (attempt !== sessionVersion) throw new Error("Sign-in cancelled.");
      if (typeof x?.access_token !== "string" || !x.access_token.trim()) {
        throw new Error("Invalid sign-in response.");
      }
      const user = await send("/auth/me", {}, x.access_token);
      if (attempt !== sessionVersion) throw new Error("Sign-in cancelled.");
      if (!user || typeof user !== "object" || Array.isArray(user) || !Object.keys(user).length) {
        throw new Error("Missing profile.");
      }
      return save(x.access_token, user);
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
