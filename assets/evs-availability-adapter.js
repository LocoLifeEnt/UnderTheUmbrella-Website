(() => {
  const CALENDAR_TIMEZONE = "America/Chicago";
  const isLocalHost = new Set(["127.0.0.1", "localhost", ""]).has(window.location.hostname);
  const requestedMode = isLocalHost
    ? new URLSearchParams(window.location.search).get("availability") || "mock"
    : window.UdaPublicEnv?.availabilityUrl ? "real-readonly" : "unavailable";
  const REAL_READONLY_ENDPOINT = isLocalHost
    ? "http://127.0.0.1:8787/api/availability"
    : window.UdaPublicEnv?.availabilityUrl || "";
  const NORMAL_BOOKING_MONTHS = 3;
  const NORMAL_NOTICE_BUSINESS_DAYS = 7;

  const contract = Object.freeze({
    slot: {
      date: "YYYY-MM-DD",
      start: "ISO datetime",
      end: "ISO datetime",
      status: "available | approval_required | unavailable",
      message: "public-safe optional message",
      noticeClass: "normal | early_booking | same_day | special_request",
    },
    day: {
      status: "available | approval_required | unavailable",
      rule: "Green if any normal available time exists; yellow if approval-required exists and no green time exists; red if no selectable time exists.",
    },
    futureApi: {
      getAvailability: "GET /api/availability?start=YYYY-MM-DD&days=31&mode=mock|real-readonly",
      createBookingHold: "POST /api/booking-holds (local prototype hold; no Google event)",
      deleteBookingHold: "DELETE /api/booking-holds/:id (local prototype release)",
    },
    privacy: [
      "Frontend receives date, start, end, status, notice class, and optional public-safe message only.",
      "Never expose Google event titles, labels, customer names, descriptions, notes, event IDs, OAuth tokens, or private reasons.",
    ],
  });

  let activeMode = requestedMode === "real-readonly"
    ? "real-readonly"
    : requestedMode === "unavailable" ? "unavailable" : "mock";

  function pad(value) { return String(value).padStart(2, "0"); }
  function ymd(date) { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }
  function parseYmd(value) {
    const [year, month, day] = String(value).split("-").map(Number);
    return new Date(year, (month || 1) - 1, day || 1, 12, 0, 0, 0);
  }
  function addDays(date, days) {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
  }
  function monthStart(offset = 0, base = new Date()) {
    return new Date(base.getFullYear(), base.getMonth() + offset, 1, 12, 0, 0, 0);
  }
  function monthEnd(offset = 0, base = new Date()) {
    return new Date(base.getFullYear(), base.getMonth() + offset + 1, 0, 12, 0, 0, 0);
  }
  function daysBetweenInclusive(start, end) {
    return Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
  }
  function isWeekend(date) { return date.getDay() === 0 || date.getDay() === 6; }
  function businessDaysUntil(date, base = new Date()) {
    const today = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 12, 0, 0, 0);
    const target = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0);
    let count = 0;
    for (let cursor = addDays(today, 1); cursor <= target; cursor = addDays(cursor, 1)) {
      if (!isWeekend(cursor)) count += 1;
    }
    return count;
  }
  function noticeClassForDate(date, base = new Date()) {
    const today = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 12, 0, 0, 0);
    const target = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0);
    if (target <= today) return "same_day";
    if (businessDaysUntil(target, today) < NORMAL_NOTICE_BUSINESS_DAYS) return "early_booking";
    return "normal";
  }
  function mockSlot(date, hour, status, message, noticeClass = "normal") {
    return { date, start: `${date}T${pad(hour)}:00:00-05:00`, end: `${date}T${pad(hour + 1)}:00:00-05:00`, status, message, noticeClass };
  }
  function statusForDay(slots) {
    if (slots.some((slot) => slot.status === "available")) return "available";
    if (slots.some((slot) => slot.status === "approval_required")) return "approval_required";
    return "unavailable";
  }
  function generateMockSlotsForDate(dateString) {
    const date = parseYmd(dateString);
    const notice = noticeClassForDate(date);
    const dayOfMonth = date.getDate();
    if (dayOfMonth % 11 === 0) return [mockSlot(dateString, 10, "unavailable", "Unavailable.")];
    if (notice === "same_day") {
      return [mockSlot(dateString, 10, "approval_required", "Same-day booking requires approval and may include an early-booking fee.", "same_day")];
    }
    if (notice === "early_booking") {
      return [
        mockSlot(dateString, 10, "approval_required", "Early Booking — inside 7 business days, approval required and fee may apply.", "early_booking"),
        mockSlot(dateString, 14, "unavailable", "Unavailable.", "early_booking"),
      ];
    }
    if (dayOfMonth % 5 === 0) return [mockSlot(dateString, 14, "approval_required", "Approval required before confirmation.")];
    return [
      mockSlot(dateString, 10, "available", "Available prototype slot."),
      mockSlot(dateString, 14, dayOfMonth % 3 === 0 ? "approval_required" : "available", dayOfMonth % 3 === 0 ? "Approval required before confirmation." : "Available prototype slot."),
      mockSlot(dateString, 18, "unavailable", "Unavailable."),
    ];
  }
  function getMockAvailability({ start, days = 31 } = {}) {
    const startDate = start ? parseYmd(start) : monthStart(0);
    const slots = [];
    for (let day = 0; day < days; day += 1) {
      const date = ymd(addDays(startDate, day));
      slots.push(...generateMockSlotsForDate(date));
    }
    return Promise.resolve({ mode: "mock", timezone: CALENDAR_TIMEZONE, contract, slots, message: "Mock availability only. No Google Calendar details are exposed." });
  }
  async function getRealReadonlyAvailability(options = {}) {
    if (!REAL_READONLY_ENDPOINT) throw new Error("Availability service is not configured.");
    const params = new URLSearchParams({ mode: "real-readonly", start: options.start || ymd(monthStart(0)), days: String(options.days || 31) });
    const response = await fetch(`${REAL_READONLY_ENDPOINT}?${params.toString()}`, { headers: { Accept: "application/json" } });
    if (!response.ok) {
      let body = {};
      try { body = await response.json(); } catch (_) {}
      throw new Error(body.publicMessage || `Local availability API unavailable (${response.status})`);
    }
    return response.json();
  }
  async function getAvailability(options = {}) {
    const mode = options.mode || activeMode;
    if (mode === "unavailable" || (!isLocalHost && !REAL_READONLY_ENDPOINT)) {
      return {
        mode: "unavailable",
        timezone: CALENDAR_TIMEZONE,
        contract,
        slots: [],
        message: "Online availability is not published yet. Contact EVS for scheduling help.",
      };
    }
    if (mode === "real-readonly") return getRealReadonlyAvailability(options);
    return getMockAvailability(options);
  }
  function setMode(nextMode) {
    if (!isLocalHost) return activeMode;
    activeMode = nextMode === "real-readonly" ? "real-readonly" : "mock";
    return activeMode;
  }
  function getMode() { return activeMode; }
  function describeStatus(status) {
    return { available: "Available", approval_required: "Needs approval", unavailable: "Unavailable" }[status] || "Unknown";
  }
  window.UtuAvailabilityAdapter = Object.freeze({
    calendarName: "UDA Bookings",
    timezone: CALENDAR_TIMEZONE,
    normalBookingMonths: NORMAL_BOOKING_MONTHS,
    normalNoticeBusinessDays: NORMAL_NOTICE_BUSINESS_DAYS,
    contract,
    getAvailability,
    getMockAvailability,
    setMode,
    getMode,
    describeStatus,
    monthStart,
    monthEnd,
    daysBetweenInclusive,
    ymd,
    parseYmd,
    statusForDay,
    noticeClassForDate,
    businessDaysUntil,
  });
})();
