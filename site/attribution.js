/* First-party attribution for launchforte.com.
 *
 * 1. Remembers how a visitor first arrived (utm_*, gclid, referrer, landing page) for 90 days.
 * 2. Writes it as one readable "came_from" line on the lead forms, so every submission says where the lead came from.
 * 3. Adds the same utm_* values to every Calendly link, so Calendly records the source on the booking.
 * 4. Pushes dataLayer events GTM can turn into GA4 key events:
 *      calendly_click   - a Calendly link was opened
 *      calendly_booked  - Calendly's embed reported a scheduled meeting
 *    (contact_sent is pushed by contact.html and the homepage quick-contact form after the form is accepted.)
 *
 * No cookies, no third-party calls. Storage can be unavailable (private mode); everything degrades to "unknown".
 */
(function () {
  var KEY = "lf_attr_v1";
  var DAYS = 90;
  var FIELDS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid"];

  function read() {
    try {
      var raw = window.localStorage.getItem(KEY);
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (!v || !v.at || Date.now() - v.at > DAYS * 864e5) return null;
      return v;
    } catch (e) { return null; }
  }
  function write(v) { try { window.localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) {} }
  // GA4 client id from the first party _ga cookie ("GA1.1.123.456" -> "123.456"). Empty when consent or GA is absent.
  function gaClientId() {
    try {
      var m = document.cookie.match(/(?:^|;\s*)_ga=([^;]+)/);
      if (!m) return "";
      var p = decodeURIComponent(m[1]).split(".");
      return p.length >= 4 ? p[p.length - 2] + "." + p[p.length - 1] : "";
    } catch (e) { return ""; }
  }
  window.lfGaClientId = gaClientId;

  var params;
  try { params = new URLSearchParams(window.location.search); } catch (e) { params = null; }
  var now = {};
  var hasCampaign = false;
  for (var i = 0; i < FIELDS.length; i++) {
    var val = params ? params.get(FIELDS[i]) : null;
    if (val) { now[FIELDS[i]] = val.slice(0, 200); hasCampaign = true; }
  }
  var ref = document.referrer && document.referrer.indexOf(window.location.host) === -1 ? document.referrer.slice(0, 300) : "";

  var first = read();
  // A new campaign click replaces the stored touch; plain internal navigation never does.
  if (!first || hasCampaign) {
    first = { at: Date.now(), landing: window.location.pathname.slice(0, 200), referrer: ref };
    for (var k in now) first[k] = now[k];
    if (!hasCampaign && !first.utm_source && ref) {
      try { first.utm_source = new URL(ref).hostname; first.utm_medium = "referral"; } catch (e) {}
    }
    write(first);
  }
  var attr = first || {};

  // 2. Lead form tracking. Forms carry one hidden "came_from" field so the notification email shows a single
  //    readable line ("chatgpt.com · first page /accounting-system-integrations") instead of eight utm rows.
  //    Older forms that still declare the individual utm_* inputs get those filled too.
  function describe() {
    var host = "";
    try { host = attr.referrer ? new URL(attr.referrer).hostname.replace(/^www\./, "") : ""; } catch (e) {}
    var parts = [];
    if (attr.gclid) parts.push("Google Ads click");
    else if (attr.utm_source) parts.push(attr.utm_source + (attr.utm_medium && attr.utm_medium !== "referral" ? " (" + attr.utm_medium + ")" : ""));
    else if (host) parts.push(host);
    else parts.push("Direct visit (typed the address or a bookmark)");
    if (attr.utm_campaign) parts.push("campaign " + attr.utm_campaign);
    if (attr.utm_term) parts.push("searched \"" + attr.utm_term + "\"");
    if (attr.landing) parts.push("first page " + attr.landing);
    if (window.location.pathname !== attr.landing) parts.push("sent from " + window.location.pathname);
    return parts.join(" \u00b7 ");
  }
  window.lfCameFrom = describe;

  function fillForm() {
    var forms = document.querySelectorAll("#contact-form, #qc-form");
    var names = FIELDS.concat(["landing", "referrer"]);
    for (var f = 0; f < forms.length; f++) {
      var cf = forms[f].querySelector('input[name="came_from"]');
      if (cf && !cf.value) cf.value = describe();
      for (var j = 0; j < names.length; j++) {
        var input = forms[f].querySelector('input[name="' + names[j] + '"]');
        if (input && !input.value) input.value = attr[names[j]] || "";
      }
      var ga = forms[f].querySelector('input[name="ga_client_id"]');
      if (ga && !ga.value) ga.value = gaClientId();
    }
  }

  // 3. Booking links (GHL calendar, legacy Calendly) carry the source.
  function tagCalendly() {
    var links = document.querySelectorAll('a[href*="calendly.com"], a[href*="leadconnectorhq.com/widget/bookings"]');
    for (var j = 0; j < links.length; j++) {
      try {
        var u = new URL(links[j].href);
        for (var f = 0; f < FIELDS.length; f++) {
          var name = FIELDS[f];
          if (name === "gclid") continue; // Calendly only passes utm_*
          if (attr[name] && !u.searchParams.get(name)) u.searchParams.set(name, attr[name]);
        }
        if (!u.searchParams.get("utm_content")) u.searchParams.set("utm_content", window.location.pathname.slice(0, 80));
        links[j].href = u.toString();
        links[j].addEventListener("click", function () {
          window.dataLayer = window.dataLayer || [];
          window.dataLayer.push({ event: "calendly_click", page: window.location.pathname, source: attr.utm_source || "direct" });
        });
      } catch (e) {}
    }
  }

  // 4. Calendly embed reports a booking through postMessage.
  window.addEventListener("message", function (e) {
    if (!e || typeof e.origin !== "string" || e.origin.indexOf("calendly.com") === -1) return;
    var d = e.data;
    if (d && d.event === "calendly.event_scheduled") {
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push({ event: "calendly_booked", page: window.location.pathname, source: attr.utm_source || "direct" });
    }
  });

  // 5. The GHL booking widget (iframe from api.leadconnectorhq.com) reports through postMessage:
  //      ["set-sticky-contacts", "_ud", "<contact json with id>"]   when the visitor submits the form
  //      ["msgsndr-booking-complete", {fingerprint, calendarId}]    when the booking is confirmed
  //    GHL itself records only "Direct traffic" for these bookings because the widget cannot see this page's URL.
  //    So the first touch kept above is sent with the GHL contact ID as one dataLayer event, ghl_booking_complete.
  //    GTM turns it into a GA4 event; the server side booking_confirmed event carries the same contact_id, which is the join.
  var ghlContactId = "";
  window.addEventListener("message", function (e) {
    if (!e || e.origin !== "https://api.leadconnectorhq.com") return;
    var d = e.data;
    if (typeof d === "string") { try { d = JSON.parse(d); } catch (x) { return; } }
    if (!d || !d.length) return;
    if (d[0] === "set-sticky-contacts" && d[1] === "_ud" && d[2]) {
      try { var c = typeof d[2] === "string" ? JSON.parse(d[2]) : d[2]; ghlContactId = String((c && (c.id || c.customer_id)) || ""); } catch (x) {}
      return;
    }
    if (d[0] !== "msgsndr-booking-complete") return;
    try {
      var sentKey = "lf_ghl_booked_" + (ghlContactId || (d[1] && d[1].fingerprint) || "x");
      if (window.sessionStorage.getItem(sentKey)) return; // one event per booking, even if the widget repeats the message
      window.sessionStorage.setItem(sentKey, "1");
    } catch (x) {}
    // Card lgk0VSQh: hand the first touch to the server so it lands on the GHL contact itself.
    if (ghlContactId) {
      try {
        var beacon = JSON.stringify({
          kind: "booking", contact_id: ghlContactId,
          booking_ref: String((d[1] && d[1].fingerprint) || ""), calendar: String((d[1] && d[1].calendarId) || "launchforte-call"),
          embed: "iframe", page: window.location.pathname,
          utm_source: attr.utm_source || "", utm_medium: attr.utm_medium || "", utm_campaign: attr.utm_campaign || "",
          utm_term: attr.utm_term || "", gclid: attr.gclid || "", landing: attr.landing || "", referrer: attr.referrer || "",
          ga_client_id: gaClientId()
        });
        var url = "/.netlify/functions/booking-source";
        if (!(navigator.sendBeacon && navigator.sendBeacon(url, new Blob([beacon], { type: "application/json" })))) {
          fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: beacon, keepalive: true }).catch(function () {});
        }
      } catch (x) {}
    }
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({
      event: "ghl_booking_complete",
      contact_id: ghlContactId || "UNKNOWN",
      page: window.location.pathname,
      booking_site: window.location.hostname.replace(/^www\./, ""),
      first_source: attr.utm_source || "direct",
      first_medium: attr.utm_medium || "none",
      first_campaign: attr.utm_campaign || "none",
      first_term: attr.utm_term || "none",
      first_landing: attr.landing || "unknown",
      first_gclid: attr.gclid ? "yes" : "no"
    });
  });

  document.addEventListener("submit", function (e) {
    var t = e && e.target;
    if (!t || (t.id !== "contact-form" && t.id !== "qc-form")) return;
    var ga = t.querySelector('input[name="ga_client_id"]');
    if (ga && !ga.value) ga.value = gaClientId();
  }, true);

  // 3b. Embedded GHL booking iframes get the same utm_* on their src (best effort; GHL still records the
  //     widget as Direct, so the booking-source beacon below is the source of truth for the CRM).
  function tagBookingFrames() {
    var frames = document.querySelectorAll('iframe[src*="leadconnectorhq.com/widget/bookings"]');
    for (var j = 0; j < frames.length; j++) {
      try {
        var u = new URL(frames[j].getAttribute("src"));
        var changed = false;
        for (var f = 0; f < FIELDS.length; f++) {
          var name = FIELDS[f];
          if (name === "gclid") continue;
          if (attr[name] && !u.searchParams.get(name)) { u.searchParams.set(name, attr[name]); changed = true; }
        }
        if (changed) frames[j].setAttribute("src", u.toString());
      } catch (e) {}
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { fillForm(); tagCalendly(); tagBookingFrames(); });
  } else { fillForm(); tagCalendly(); tagBookingFrames(); }
})();
