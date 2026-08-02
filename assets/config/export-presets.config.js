(() => {
  window.UtuExportPresetsConfig = Object.freeze({
    version: "0.1.0-local-prototype",
    sourcePolicy: {
      master: "Store one protected high-quality RGB master. Never overwrite the master. Derivatives are generated from the best master, not from compressed derivatives.",
      cmyk: "CMYK is generated only when the actual printer or print-condition ICC profile/specification is supplied; otherwise manual review is required.",
      upscale: "AI upscaling is adapter-gated. It may improve output size but must never claim to recreate real captured detail.",
    },
    presets: {
      "full-quality": { label: "Full Resolution Master", use: "Full Quality", format: "jpg", colorSpace: "sRGB", quality: 95, crop: "none", manualReview: false, naming: "{project}-{file}-full-quality" },
      "website-standard": { label: "Website", use: "Website", width: 1600, height: 1200, aspectRatio: "4:3", format: "jpg", colorSpace: "sRGB", quality: 82, crop: "subject-safe", manualReview: false, naming: "{project}-{file}-web" },
      "profile-picture": { label: "Profile Picture", use: "Profile Picture", width: 1080, height: 1080, aspectRatio: "1:1", format: "jpg", colorSpace: "sRGB", quality: 90, crop: "face-safe", manualReview: false, naming: "{project}-{file}-profile" },
      "instagram-feed-portrait": { label: "Instagram Feed Portrait", platform: "Instagram", placement: "Feed portrait", use: "Social Media", width: 1080, height: 1350, aspectRatio: "4:5", format: "jpg", colorSpace: "sRGB", quality: 88, crop: "subject-safe", safeAreas: "top/bottom caption safe", manualReview: false },
      "instagram-square": { label: "Instagram Feed Square", platform: "Instagram", placement: "Feed square", use: "Social Media", width: 1080, height: 1080, aspectRatio: "1:1", format: "jpg", colorSpace: "sRGB", quality: 88, crop: "subject-safe", manualReview: false },
      "instagram-story": { label: "Instagram Story", platform: "Instagram", placement: "Story", use: "Social Media", width: 1080, height: 1920, aspectRatio: "9:16", format: "jpg", colorSpace: "sRGB", quality: 88, crop: "story-safe", safeAreas: "top/bottom UI safe", manualReview: false, naming: "{project}-{file}-instagram-story" },
      "tiktok-vertical": { label: "TikTok Vertical", platform: "TikTok", placement: "Vertical post", use: "Social Media", width: 1080, height: 1920, aspectRatio: "9:16", format: "jpg", colorSpace: "sRGB", quality: 88, crop: "vertical-safe", manualReview: false },
      "youtube-thumbnail": { label: "YouTube Thumbnail", platform: "YouTube", placement: "Thumbnail", use: "Social Media", width: 1280, height: 720, aspectRatio: "16:9", format: "jpg", colorSpace: "sRGB", quality: 90, crop: "title-safe", safeAreas: "center title/action safe", manualReview: false },
      "facebook-cover": { label: "Facebook Cover Photo", platform: "Facebook", placement: "Cover photo", use: "Social Media", width: 1640, height: 924, aspectRatio: "205:116", format: "jpg", colorSpace: "sRGB", quality: 88, crop: "wide-safe", manualReview: false },
      "standard-print-8x10": { label: "8×10 Print Ready", use: "Standard Print", widthIn: 8, heightIn: 10, ppi: 300, aspectRatio: "4:5", format: "jpg", colorSpace: "sRGB", quality: 95, crop: "print-safe", printReady: true, manualReview: false },
      "poster-large-format": { label: "Poster / Large Format", use: "Poster / Large Format", widthIn: 24, heightIn: 36, ppi: 200, aspectRatio: "2:3", format: "jpg", colorSpace: "sRGB", quality: 95, crop: "manual-preview", printReady: "conditional", manualReview: "auto-if-source-insufficient" },
      "professional-print-cmyk": { label: "Professional Print", use: "Professional Print", format: "pdf_or_tiff", colorSpace: "CMYK", requiresPrinterSpecs: true, requiresIccProfile: true, bleedRequired: true, manualReview: true },
      "billboard-special-use": { label: "Billboard / Special Use", use: "Billboard / Special Use", requiresViewingDistance: true, requiresPrinterSpecs: true, manualReview: true, upscaleDecision: "manual_review_required" },
    },
    socialPlacements: {
      Instagram: ["Feed portrait", "Feed square", "Story", "Reel cover", "Profile picture"],
      TikTok: ["Vertical post", "Profile picture", "Cover image"],
      YouTube: ["Thumbnail", "Channel banner", "Profile picture", "Community post"],
      Facebook: ["Feed", "Story", "Reel", "Cover photo", "Profile picture", "Event header"],
      Snapchat: ["Story", "Spotlight", "Profile"],
      X: ["Post", "Header", "Profile picture"],
      LinkedIn: ["Post", "Banner", "Profile picture"],
      Pinterest: ["Pin", "Board cover"],
      Other: ["Custom dimensions", "EVS review request"],
    },
  });
})();
