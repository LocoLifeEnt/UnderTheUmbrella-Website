(() => {
  const leaf = (label, options = {}) => ({ label, children: [], ...options });
  const tree = {
    label: "EVS",
    children: [
      {
        label: "Photography",
        type: "category",
        children: [
          { label: "Portraits", type: "category", children: ["Solo", "Couples", "Family", "Maternity", "Graduation", "Headshots", "Creative"].map((name) => leaf(name, { service: true })) },
          { label: "Events", type: "category", children: ["Weddings", "Birthdays", "Baby Showers", "Gender Reveals", "Proms", "Corporate", "Church", "Concerts"].map((name) => leaf(name, { service: true })) },
          { label: "Commercial", type: "category", children: ["Brand Shoots", "Product Photography", "Clothing Brands", "Real Estate", "Food", "Automotive", "Fashion"].map((name) => leaf(name, { service: true })) },
          { label: "Specialty", type: "category", children: ["Drone", "Street", "Fitness", "Pets", "Cosplay", "Fine Art"].map((name) => leaf(name, { service: true })) },
        ],
      },
      {
        label: "Videography",
        type: "category",
        children: [
          { label: "Entertainment", type: "category", children: ["Music Videos", "Short Films", "Documentaries", "YouTube", "Streaming", "Gaming", "Trailers"].map((name) => leaf(name, { service: true })) },
          { label: "Business", type: "category", children: ["Commercials", "Brand Videos", "Product Videos", "Testimonials", "Social Reels"].map((name) => leaf(name, { service: true })) },
          { label: "Events", type: "category", children: ["Weddings", "Birthdays", "Live Performances", "Sports", "Graduations"].map((name) => leaf(name, { service: true })) },
          { label: "Editing", type: "category", children: ["Video Editing", "Color Grading", "Audio Cleanup", "Captions", "Subtitles", "Short-form Reels"].map((name) => leaf(name, { service: true })) },
        ],
      },
      {
        label: "Graphic Design",
        type: "category",
        children: [
          { label: "Design", type: "category", children: ["Logo Design", "Brand Identity", "Business Cards", "Flyers", "Posters"].map((name) => leaf(name, { service: true })) },
          { label: "Covers", type: "category", children: ["Album Covers", "Book Covers", "YouTube Thumbnails", "Social Media Graphics", "Website Graphics"].map((name) => leaf(name, { service: true })) },
          { label: "Photo Edit", type: "category", children: ["Background Removal", "Object Removal", "Color Correction", "Retouching"].map((name) => leaf(name, { service: true })) },
          { label: "Artwork", type: "category", children: ["Composites", "Manipulation", "Digital Art", "Promo Graphics"].map((name) => leaf(name, { service: true })) },
        ],
      },
    ],
  };

  const baseRules = {
    default: {
      displayNameSuffix: "EVS Service",
      people: { mode: "enabled", default: "one_person", min: 1, max: 8 },
      visibility: {
        duration: true,
        numberOfPeople: true,
        locationType: true,
        eventDetails: false,
        attendance: false,
        coverage: false,
        studioOnly: true,
        outdoorOnly: true,
        groupOnly: false,
        rawOption: true,
        advancedEditing: true,
        travel: true,
      },
      bufferMinutes: 30,
      includedFinishedPhotos: 8,
      extraFinishedPhotoPrice: 18,
    },
    solo: {
      match: { leaf: "Solo" },
      displayName: "Solo Portrait Session",
      people: { mode: "locked", default: "one_person", min: 1, max: 1 },
      visibility: { numberOfPeople: false, groupOnly: false, eventDetails: false, attendance: false, coverage: false },
      includedFinishedPhotos: 8,
      bufferMinutes: 20,
    },
    couples: {
      match: { leaf: "Couples" },
      displayName: "Couples Portrait Session",
      people: { mode: "locked", default: "two_people", min: 2, max: 2 },
      visibility: { numberOfPeople: false, groupOnly: false, eventDetails: false, attendance: false, coverage: false },
      includedFinishedPhotos: 10,
      bufferMinutes: 25,
    },
    group: {
      matchAnyLeaf: ["Family", "Maternity", "Graduation", "Creative", "Brand Shoots", "Clothing Brands", "Fashion"],
      displayNameSuffix: "Group / Creative Session",
      people: { mode: "enabled", default: "small_group", min: 3, max: 12 },
      visibility: { numberOfPeople: true, groupOnly: true, eventDetails: false, attendance: false, coverage: false },
      includedFinishedPhotos: 12,
      bufferMinutes: 30,
    },
    headshot: {
      match: { leaf: "Headshots" },
      displayName: "Headshot Session",
      people: { mode: "enabled", default: "one_person", min: 1, max: 6 },
      visibility: { eventDetails: false, attendance: false, coverage: false, groupOnly: false },
      includedFinishedPhotos: 4,
      bufferMinutes: 15,
    },
    event: {
      matchAnyParent: ["Events"],
      displayNameSuffix: "Event Coverage",
      people: { mode: "locked", default: "larger_group", min: 1, max: 999 },
      visibility: { numberOfPeople: false, eventDetails: true, attendance: true, coverage: true, groupOnly: false, rawOption: true, travel: true },
      includedFinishedPhotos: 25,
      bufferMinutes: 45,
    },
    design: {
      matchAnyCategory: ["Graphic Design"],
      displayNameSuffix: "Design Project",
      people: { mode: "locked", default: "one_person", min: 1, max: 1 },
      visibility: { duration: false, numberOfPeople: false, locationType: false, eventDetails: false, attendance: false, coverage: false, studioOnly: false, outdoorOnly: false, travel: false, rawOption: false },
      includedFinishedPhotos: 0,
      bufferMinutes: 0,
    },
    video: {
      matchAnyCategory: ["Videography"],
      displayNameSuffix: "Video Project",
      people: { mode: "enabled", default: "one_person", min: 1, max: 999 },
      visibility: { coverage: true, eventDetails: true, attendance: true, advancedEditing: true, rawOption: false },
      includedFinishedPhotos: 0,
      bufferMinutes: 45,
    },
  };

  function normalize(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  }

  function findRule(pathLabels = []) {
    const category = pathLabels[0] || "";
    const parent = pathLabels[1] || "";
    const leafName = pathLabels[2] || "";
    const ordered = ["solo", "couples", "group", "headshot", "event", "design", "video"];
    for (const key of ordered) {
      const rule = baseRules[key];
      if (rule.match?.leaf === leafName) return { key, ...mergeRule(rule) };
      if (rule.matchAnyLeaf?.includes(leafName)) return { key, ...mergeRule(rule) };
      if (rule.matchAnyParent?.includes(parent)) return { key, ...mergeRule(rule) };
      if (rule.matchAnyCategory?.includes(category)) return { key, ...mergeRule(rule) };
    }
    return { key: "default", ...mergeRule({}) };
  }

  function mergeRule(rule) {
    return {
      ...baseRules.default,
      ...rule,
      people: { ...baseRules.default.people, ...(rule.people || {}) },
      visibility: { ...baseRules.default.visibility, ...(rule.visibility || {}) },
    };
  }

  window.UtuEvsServicePathsConfig = Object.freeze({
    version: "0.2.0-local-prototype",
    tree,
    rules: baseRules,
    normalize,
    findRule,
    categorySelectionRule: "Navigation categories are never purchasable and never add money. Pricing begins only at leaf service selection or priced options.",
  });
})();
