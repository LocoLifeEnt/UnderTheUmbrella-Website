(() => {
  const config = window.UdaApiConfig || {
    apiBase: "",
    mode: "production",
    productionMissing: true,
  };
  const FRIENDLY_CONNECTION_ERROR =
    "We’re having trouble connecting right now. Please try again.";

  function trimSlash(value) {
    return String(value || "").replace(/\/$/, "");
  }
  function joinUrl(path, base = config.apiBase) {
    if (!base) return "";
    return `${trimSlash(base)}${path.startsWith("/") ? path : `/${path}`}`;
  }
  function getSession() {
    try {
      return JSON.parse(localStorage.getItem("utu-supabase-session") || "null");
    } catch (_) {
      return null;
    }
  }
  function setSession(session) {
    if (session?.access_token)
      localStorage.setItem("utu-supabase-session", JSON.stringify(session));
    else localStorage.removeItem("utu-supabase-session");
  }
  function authToken() {
    return getSession()?.access_token || config.supabaseAnonKey || "";
  }
  function headersWithAuth(extra = {}, includeSupabaseAuth = true) {
    const token = authToken();
    return {
      Accept: "application/json",
      ...(extra || {}),
      ...(includeSupabaseAuth && config.supabaseAnonKey
        ? { apikey: config.supabaseAnonKey }
        : {}),
      ...(includeSupabaseAuth && token
        ? { Authorization: `Bearer ${token}` }
        : {}),
    };
  }
  function connectionError(detail) {
    const error = new Error(FRIENDLY_CONNECTION_ERROR);
    error.status = 0;
    error.detail = detail;
    return error;
  }
  async function parseJson(response) {
    return await response.json().catch(() => ({}));
  }
  async function request(path, options = {}) {
    const url = joinUrl(path);
    if (!url) throw connectionError("Backend API base is not configured.");
    let response;
    try {
      response = await fetch(url, {
        credentials: "include",
        cache: "no-store",
        ...options,
        headers: headersWithAuth(
          {
            ...(options.body ? { "Content-Type": "application/json" } : {}),
            ...(options.headers || {}),
          },
          false,
        ),
      });
    } catch (error) {
      throw connectionError(error.message || "Network request failed.");
    }
    const body = await parseJson(response);
    if (!response.ok) {
      const error = new Error(
        body.publicMessage ||
          body.msg ||
          body.error_description ||
          body.error ||
          `Request failed (${response.status})`,
      );
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }
  async function supabaseAuth(path, body) {
    if (!config.supabaseUrl || !config.supabaseAnonKey)
      throw connectionError("Supabase Auth is not configured.");
    let response;
    try {
      response = await fetch(
        `${trimSlash(config.supabaseUrl)}/auth/v1/${path}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: config.supabaseAnonKey,
            Authorization: `Bearer ${config.supabaseAnonKey}`,
          },
          body: JSON.stringify(body || {}),
        },
      );
    } catch (error) {
      throw connectionError(error.message || "Supabase Auth request failed.");
    }
    const data = await parseJson(response);
    if (!response.ok)
      throw new Error(
        data.msg ||
          data.error_description ||
          data.error ||
          FRIENDLY_CONNECTION_ERROR,
      );
    if (data.access_token) setSession(data);
    return data;
  }
  async function functionRequest(functionName, body = {}, options = {}) {
    if (!config.functionsBase)
      throw connectionError("Supabase Functions base URL is not configured.");
    let response;
    try {
      response = await fetch(
        `${trimSlash(config.functionsBase)}/${functionName}`,
        {
          method: "POST",
          headers: headersWithAuth(
            { "Content-Type": "application/json" },
            true,
          ),
          body: JSON.stringify(body),
          signal: options.signal,
        },
      );
    } catch (error) {
      throw connectionError(error.message || "Function request failed.");
    }
    const data = await parseJson(response);
    if (!response.ok) {
      const error = new Error(
        data.publicMessage || data.error || FRIENDLY_CONNECTION_ERROR,
      );
      error.status = response.status;
      error.body = data;
      throw error;
    }
    return data;
  }
  function get(path) {
    return request(path);
  }
  function post(path, body = {}) {
    return request(path, { method: "POST", body: JSON.stringify(body) });
  }
  const auth = {
    session: getSession,
    async signup({ email, password, username, marketingOptIn, redirectTo }) {
      if (config.flags?.useSupabaseAuth && config.mode === "production") {
        return supabaseAuth("signup", {
          email,
          password,
          options: {
            emailRedirectTo: redirectTo || `${location.origin}/pages/auth.html`,
            data: { username, marketing_opt_in: Boolean(marketingOptIn) },
          },
        });
      }
      return post("/api/auth/signup", {
        email,
        password,
        confirmPassword: password,
        username,
        marketingOptIn,
      });
    },
    async login({ identity, password }) {
      if (config.flags?.useSupabaseAuth && config.mode === "production") {
        if (!String(identity || "").includes("@"))
          throw new Error(
            "Use your email address for production login. Username alias login requires the server-side alias function gate.",
          );
        return supabaseAuth("token?grant_type=password", {
          email: identity,
          password,
        });
      }
      return post("/api/auth/login", { identity, password });
    },
    async forgotPassword({ email, redirectTo }) {
      if (config.flags?.useSupabaseAuth && config.mode === "production")
        return supabaseAuth("recover", {
          email,
          gotrue_meta_security: {},
          redirect_to: redirectTo || `${location.origin}/pages/auth.html`,
        });
      return post("/api/auth/forgot-password", { email });
    },
    async logout() {
      if (config.flags?.useSupabaseAuth && config.mode === "production") {
        const session = getSession();
        if (session?.access_token && config.supabaseUrl) {
          try {
            await fetch(`${trimSlash(config.supabaseUrl)}/auth/v1/logout`, {
              method: "POST",
              headers: headersWithAuth({}, true),
            });
          } catch (_) {}
        }
        setSession(null);
        return { ok: true };
      }
      return post("/api/auth/logout", {});
    },
  };
  window.UdaApi = Object.freeze({
    config,
    FRIENDLY_CONNECTION_ERROR,
    request,
    get,
    post,
    joinUrl,
    functionRequest,
    auth,
    getSession,
    setSession,
    headersWithAuth,
  });
})();
