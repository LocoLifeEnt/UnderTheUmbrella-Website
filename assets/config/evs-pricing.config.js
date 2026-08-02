(() => {
  const services = {
    Photography: {
      label: "Photography",
      base: 120,
      types: {
        Portraits: { label: "Portraits", modifier: 35, sessions: { Solo: 0, Couples: 45, Family: 80, Maternity: 70, Graduation: 55, Headshots: 25, Creative: 95 } },
        Events: { label: "Events", modifier: 180, sessions: { Weddings: 380, Birthdays: 120, "Baby Showers": 130, "Gender Reveals": 130, Proms: 110, Corporate: 170, Church: 90, Concerts: 210 } },
        Commercial: { label: "Commercial", modifier: 140, sessions: { "Brand Shoots": 120, "Product Photography": 150, "Clothing Brands": 160, "Real Estate": 135, Food: 115, Automotive: 175, Fashion: 165 } },
        Specialty: { label: "Specialty", modifier: 110, sessions: { Drone: 160, Street: 55, Fitness: 75, Pets: 60, Cosplay: 95, "Fine Art": 130 } },
      },
    },
    Videography: {
      label: "Videography",
      base: 180,
      types: {
        Entertainment: { label: "Entertainment", modifier: 160, sessions: { "Music Videos": 260, "Short Films": 340, Documentaries: 360, YouTube: 140, Streaming: 120, Gaming: 150, Trailers: 210 } },
        Business: { label: "Business", modifier: 190, sessions: { Commercials: 300, "Brand Videos": 250, "Product Videos": 220, Testimonials: 150, "Social Reels": 110 } },
        Events: { label: "Events", modifier: 220, sessions: { Weddings: 460, Birthdays: 180, "Live Performances": 240, Sports: 210, Graduations: 190 } },
        Editing: { label: "Editing", modifier: 90, sessions: { "Video Editing": 140, "Color Grading": 120, "Audio Cleanup": 75, Captions: 65, Subtitles: 80, "Short-form Reels": 95 } },
      },
    },
    "Graphic Design": {
      label: "Graphic Design",
      base: 95,
      types: {
        Design: { label: "Design", modifier: 55, sessions: { "Logo Design": 140, "Brand Identity": 260, "Business Cards": 60, Flyers: 70, Posters: 80 } },
        Covers: { label: "Covers", modifier: 65, sessions: { "Album Covers": 115, "Book Covers": 130, "YouTube Thumbnails": 45, "Social Media Graphics": 55, "Website Graphics": 95 } },
        "Photo Edit": { label: "Photo Edit", modifier: 45, sessions: { "Background Removal": 35, "Object Removal": 45, "Color Correction": 50, Retouching: 80 } },
        Artwork: { label: "Artwork", modifier: 80, sessions: { Composites: 120, Manipulation: 100, "Digital Art": 150, "Promo Graphics": 90 } },
      },
    },
  };

  const pricing = {
    pricingStatus: "sandbox_unapproved",
    pricingNotice: "Sandbox values exist only to test quote math. Public prices are unavailable until the owner approves authoritative server pricing.",
    screenNotice: "SANDBOX ESTIMATE — UNAPPROVED — NOT A PUBLIC OFFER OR PAYMENT REQUEST",
    currency: "USD",
    depositRate: 0.5,
    taxRate: 0,
    bookingHold: { holdMinutes: 15, graceMinutes: 5, maxTotalMinutes: 20 },
    minimumNotice: { normalBusinessDays: 7, sameDayRequiresApproval: true, earlyBookingFeeKey: "early_booking" },
    services,
    options: {
      durations: {
        one_hour: { label: "1 hour session", price: 0, minutes: 60, summary: "1-hour minimum" },
        two_hours: { label: "2 hour session", price: 95, minutes: 120, summary: "Extended coverage" },
        half_day: { label: "Half-day creative block", price: 260, minutes: 240, summary: "Larger prototype block" },
      },
      people: {
        one_person: { label: "1 person", price: 0, count: 1 },
        two_people: { label: "2 people", price: 30, count: 2 },
        small_group: { label: "3–5 people", price: 65, min: 3, max: 5 },
        larger_group: { label: "6+ people / event crowd", price: 120, min: 6, max: 999 },
      },
      locationTypes: {
        studio_or_local: { label: "Studio or local meet-up", price: 0, kind: "studio" },
        client_location: { label: "Client-selected location", price: 40, kind: "client" },
        outdoor_scouted: { label: "Outdoor/scouted location", price: 60, kind: "outdoor" },
        multi_location: { label: "Multiple locations", price: 120, kind: "multi" },
      },
      photoQuantities: {
        standard_gallery: { label: "Standard proof gallery", price: 0, includedFinishedPhotos: 8 },
        expanded_gallery: { label: "Expanded proof gallery", price: 75, includedFinishedPhotos: 14 },
        full_story_gallery: { label: "Full story proof gallery", price: 150, includedFinishedPhotos: 25 },
      },
      editQuantities: {
        standard_edits: { label: "Standard edits", price: 0 },
        extra_edits: { label: "Extra edits", price: 85 },
        premium_edit_set: { label: "Premium edit set", price: 170 },
      },
      advancedEditing: {
        basic_cleanup: { label: "Basic cleanup", price: 0 },
        skin_retouch: { label: "Skin retouch / polish", price: 55 },
        composite_work: { label: "Composite or object work", price: 130 },
        advanced_concept: { label: "Advanced concept edit", price: 220 },
      },
      rawOptions: {
        no_raw: { label: "No RAW files", price: 0 },
        raw_review_only: { label: "RAW review conversation", price: 35 },
        raw_delivery: { label: "Prototype RAW delivery option", price: 120 },
      },
      travel: {
        local_travel: { label: "Local included travel", price: 0, discountExcluded: true },
        near_city: { label: "Near-city travel", price: 45, discountExcluded: true },
        regional: { label: "Regional travel estimate", price: 125, discountExcluded: true },
        custom_travel: { label: "Custom travel request", price: 0, requiresApproval: true, discountExcluded: true },
      },
      coverage: {
        standard_coverage: { label: "Standard coverage", price: 0 },
        highlight_coverage: { label: "Highlights + key moments", price: 95 },
        full_coverage: { label: "Full event coverage", price: 220 },
      },
    },
    addOns: {
      extra_finished_photo: { label: "Extra finished photo", price: 18, unit: "photo" },
      advanced_retouching: { label: "Advanced retouching", price: 55 },
      raw_files: { label: "RAW files when offered", price: 120 },
      early_booking: { label: "Early booking / rush request", price: 45, requiresApproval: true, discountExcluded: true },
      travel: { label: "Travel estimate", price: 45, discountExcluded: true },
      graphics: { label: "Graphic design add-on", price: 70 },
      video_extras: { label: "Video extras / social cutdowns", price: 90 },
      storage: { label: "Extended storage", price: 25 },
      custom_request: { label: "Custom request", price: 0, requiresApproval: true },
    },
    printProducts: {
      print_4x6: { label: "4×6 Print", price: 4, depositRate: 0, productionDays: "5–10 business days" },
      print_8x10: { label: "8×10 Print", price: 12, depositRate: 0, productionDays: "5–10 business days" },
      print_11x14: { label: "11×14 Print", price: 24, depositRate: 0.5, productionDays: "7–14 business days" },
      canvas_16x20: { label: "16×20 Canvas", price: 85, depositRate: 0.5, productionDays: "10–20 business days" },
    },
    printBundleRules: [
      { id: "prints-2-plus", label: "Bundle auto-applied: 2+ prints", productIds: ["print_4x6", "print_8x10", "print_11x14"], minimumQuantity: 2, discountPercent: 0.05 },
      { id: "prints-5-plus", label: "Bundle auto-applied: 5+ prints", productIds: ["print_4x6", "print_8x10", "print_11x14"], minimumQuantity: 5, discountPercent: 0.12 },
    ],
    discounts: {
      freePortalIntro: { promotionId: "free-portal-intro-5", label: "Free verified portal account introductory discount", percent: 0.05, oneTime: true, statusFlow: ["available", "claimed", "redeemed", "expired", "canceled"], eligibleCurrentPurchaseOnly: true },
      finalCheckoutOffer: { promotionId: "final-checkout-offer", label: "Final checkout membership offer", maxPercent: 0.2 },
      exclusions: ["taxes", "shipping", "travel", "rush fees", "third-party expenses", "already-discounted packages", "selected print products", "custom expenses"],
    },
    memberships: {
      tiers: {
        tier1: { name: "Umbrella Member", monthlyPrice: null, discountPercent: 0.10, enrollmentAvailable: false, disclosure: "Paid monthly enrollment is unavailable until the monthly amount and final terms are owner-approved." },
        tier2: { name: "Umbrella Plus", monthlyPrice: null, discountPercent: 0.15, enrollmentAvailable: false, disclosure: "Paid monthly enrollment is unavailable until the monthly amount and final terms are owner-approved." },
        tier3: { name: "Umbrella VIP", monthlyPrice: null, discountPercent: 0.20, enrollmentAvailable: false, disclosure: "Paid monthly enrollment is unavailable until the monthly amount and final terms are owner-approved." },
      },
    },
    terms: {
      status: "draft_not_approved",
      version: "draft-v0.2",
      effectiveDate: "DRAFT — NOT EFFECTIVE",
      documentId: "EVS-TERMS-DRAFT-V0.2",
      htmlPath: "assets/docs/evs-terms-draft-v0.2.html",
      pdfPath: "assets/docs/evs-terms-draft-v0.2.pdf",
      checkoutNotice: "Sandbox testing requires acceptance of the identified draft document. Public payment remains disabled until approved terms replace it.",
    },
    emailIdentities: {
      welcome: "Under Da Umbrella <admin@underdaumbrella.com>",
      booking: "Eye Vision Studioz <evs@underdaumbrella.com>",
      receipt: "Under Da Umbrella Receipts <receipts@underdaumbrella.com>",
      support: "Customer Support <support@underdaumbrella.com>",
      legal: "Under Da Umbrella Legal <legal@underdaumbrella.com>",
    },
  };

  window.UtuEvsPricingConfig = Object.freeze(pricing);
})();
