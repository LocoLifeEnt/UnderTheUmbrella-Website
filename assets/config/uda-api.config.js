(() => {
  const params = new URLSearchParams(window.location.search);
  const publicEnv = window.UdaPublicEnv || {};
  const localHosts = new Set(["127.0.0.1", "localhost", ""]);
  const isLocalHost = localHosts.has(window.location.hostname);
  const stored = (key) => {
    if (!isLocalHost) return "";
    try { return localStorage.getItem(key) || ""; } catch (_) { return ""; }
  };
  const override = (key, storageKey) => isLocalHost
    ? params.get(key) || stored(storageKey)
    : "";
  const mode = isLocalHost
    ? override("mode", "utu-api-mode") || "development"
    : "production";
  const defaultLocalBase = "http://127.0.0.1:8790";
  const apiBase =
    override("api", "utu-api-base") ||
    (mode === "production" ? publicEnv.apiBaseUrl || "" : defaultLocalBase);
  const supabaseUrl =
    override("supabaseUrl", "utu-supabase-url") ||
    publicEnv.supabaseUrl ||
    "";
  const supabaseAnonKey =
    override("supabaseAnonKey", "utu-supabase-anon-key") ||
    publicEnv.supabaseAnonKey ||
    "";
  const functionsBase =
    override("functionsBase", "utu-functions-base") ||
    (supabaseUrl ? `${supabaseUrl.replace(/\/$/, "")}/functions/v1` : "");
  const stripePublishableKey =
    override("stripePk", "utu-stripe-publishable-key") ||
    publicEnv.stripePublishableKey ||
    "";
  const stripeMode = stripePublishableKey.startsWith("pk_test_")
    ? "test"
    : stripePublishableKey.startsWith("pk_live_") ? "live" : "unconfigured";
  const authMissing = mode === "production" && (!supabaseUrl || !supabaseAnonKey);
  const checkoutMissing = !supabaseUrl || !supabaseAnonKey || !functionsBase || stripeMode !== "test";
  const publicCommerceReady = false;

  window.UdaApiConfig = Object.freeze({
    mode,
    apiBase,
    supabaseUrl,
    supabaseAnonKey,
    supabaseProjectRef: override("supabaseProjectRef", "utu-supabase-project-ref") || publicEnv.supabaseProjectRef || "",
    functionsBase,
    stripePublishableKey,
    productionMissing: authMissing,
    checkoutMissing,
    stripeMode,
    publicCommerceReady,
    productionSourceOfTruth: "Internal UnderTheUmbrella Supabase backend",
    localAdapterRole: "development-test-only",
    availabilityUrl: publicEnv.availabilityUrl || "",
    calendar: {
      name: "UDA Bookings",
      id: "c_9e75bf3b2069b5cb68bce4be625c4b2b95baef1339a9203afb9651b6154c6c1f@group.calendar.google.com",
      timezone: "America/Chicago",
    },
    flags: {
      allowDevelopmentPreviews: mode !== "production",
      allowMockPayments: mode !== "production",
      allowPrototypePricing: mode !== "production",
      allowPublicCheckout: mode !== "production" && !checkoutMissing,
      allowPaidMembershipEnrollment: false,
      allowEmailPreview: mode !== "production",
      allowSeedData: mode !== "production",
      useSupabaseAuth:
        mode === "production" || Boolean(supabaseUrl && supabaseAnonKey),
      useStripePaymentElement: mode !== "production" && !checkoutMissing,
    },
  });
})();
