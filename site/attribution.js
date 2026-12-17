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
  var LAST_KEY = "lf_attr_last_v1";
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
  // Card lgk0VSQh: the first touch is never replaced inside its 90 day window. A later tagged or
  // external arrival is kept apart as the latest assisting touch, so direct and assisted credit stay separate.
  var touchNow = null;
  if (hasCampaign || ref) {
    touchNow = { at: Date.now(), landing: window.location.pathname.slice(0, 200), referrer: ref };
    for (var k in now) touchNow[k] = now[k];
    if (!hasCampaign && ref) {
      try { touchNow.utm_source = new URL(ref).hostname; touchNow.utm_medium = "referral"; } catch (e) {}
    }
  }
  if (!first) {
    first = touchNow || { at: Date.now(), landing: window.location.pathname.slice(0, 200), referrer: "" };
    write(first);
  } else if (touchNow) {
    try { window.localStorage.setItem(LAST_KEY, JSON.stringify(touchNow)); } catch (e) {}
  }
  function readLast() {
    try {
      var raw = window.localStorage.getItem(LAST_KEY);
      var v = raw ? JSON.parse(raw) : null;
      return v && v.at && v.at > first.at && Date.now() - v.at <= DAYS * 864e5 ? v : null;
    } catch (e) { return null; }
  }
  // "source|medium|campaign|gclid yes/no|landing", blank when there is no later touch (unknown stays blank).
  function lastTouch() {
    var l = readLast();
    if (!l) return "";
    return [l.utm_source || "", l.utm_medium || "", l.utm_campaign || "", l.gclid ? "gclid" : "", l.landing || ""].join("|").slice(0, 300);
  }
  window.lfLastTouch = lastTouch;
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
      var lt = forms[f].querySelector('input[name="last_touch"]');
      if (lt && !lt.value) lt.value = lastTouch();
    }
  }

  // 3. Booking links (GHL calendar, legacy Calendly) carry the source.
  function tagCalendly() {
    var links = document.querySelectorAll('a[href*="calendly.com"], a[href*="leadconnectorhq.com/widget/bookings"]');
    for (var j = 0; j < links.length; j++) {
      try {
        var u = new URL(links[j].href);
        var ghl = /leadconnectorhq\.com$/.test(u.hostname);
        for (var f = 0; f < FIELDS.length; f++) {
          var name = FIELDS[f];
          if (name === "gclid" && !ghl) continue; // Calendly only passes utm_*; the GHL hosted page keeps gclid
          if (attr[name] && !u.searchParams.get(name)) u.searchParams.set(name, attr[name]);
        }
        // Card lgk0VSQh: the hosted Audit page is a separate tab, so its path is named in utm_content.
        if (!u.searchParams.get("utm_content")) u.searchParams.set("utm_content", (ghl ? "audit-hosted " : "") + window.location.pathname.slice(0, 80));
        links[j].href = u.toString();
        links[j].addEventListener("click", function (ev) {
          // The GA client id can appear after page load (consent), so it is added at click time.
          try {
            var a = ev.currentTarget, cu = new URL(a.href), cid = gaClientId();
            if (/leadconnectorhq\.com$/.test(cu.hostname) && cid && !cu.searchParams.get("lf_gcid")) { cu.searchParams.set("lf_gcid", cid); a.href = cu.toString(); }
          } catch (x) {}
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
      if (ghlContactId && pendingBooking) { var p = pendingBooking; pendingBooking = null; reportBooking(p.ref, p.cal); }
      return;
    }
    if (d[0] !== "msgsndr-booking-complete") return;
    var bookingRef = String((d[1] && d[1].fingerprint) || "");
    var cal = String((d[1] && d[1].calendarId) || "launchforte-call");
    // Card lgk0VSQh: one event per booking (contact plus booking reference), so a second appointment
    // for the same contact is still reported. A booking that arrives before the contact id waits for it.
    // If the contact id never comes within 8 seconds, GA4 still gets the booking (contact UNKNOWN) and the
    // booking stays pending, so a contact id that arrives later still sends the CRM beacon once.
    if (!ghlContactId) { pendingBooking = { ref: bookingRef, cal: cal }; setTimeout(function () { if (pendingBooking && !ghlContactId) pushBookingEvent(pendingBooking.ref); }, 8000); return; }
    reportBooking(bookingRef, cal);
  });
  var pendingBooking = null;
  function once(key) {
    try { if (window.sessionStorage.getItem(key)) return false; window.sessionStorage.setItem(key, "1"); } catch (x) {}
    return true;
  }
  function reportBooking(bookingRef, cal) {
    // The CRM beacon is sent once per contact plus booking; the GA4 event once per booking (the widget can repeat messages).
    if (ghlContactId && once("lf_ghl_beacon_" + ghlContactId + "_" + (bookingRef || "noref"))) {
      try {
        var beacon = JSON.stringify({
          kind: "booking", contact_id: ghlContactId,
          booking_ref: bookingRef, calendar: cal,
          embed: "iframe", page: window.location.pathname,
          utm_source: attr.utm_source || "", utm_medium: attr.utm_medium || "", utm_campaign: attr.utm_campaign || "",
          utm_term: attr.utm_term || "", gclid: attr.gclid || "", landing: attr.landing || "", referrer: attr.referrer || "",
          ga_client_id: gaClientId(), last_touch: lastTouch()
        });
        var url = "/.netlify/functions/booking-source";
        if (!(navigator.sendBeacon && navigator.sendBeacon(url, new Blob([beacon], { type: "application/json" })))) {
          fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: beacon, keepalive: true }).catch(function () {});
        }
      } catch (x) {}
    }
    pushBookingEvent(bookingRef);
  }
  function pushBookingEvent(bookingRef) {
    if (!once("lf_ghl_booked_" + (bookingRef || "noref") + (bookingRef ? "" : "_" + (ghlContactId || "nocontact")))) return;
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
      first_gclid: attr.gclid ? "yes" : "no",
      booking_ref: bookingRef || "UNKNOWN"
    });
  }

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
          if (attr[name] && !u.searchParams.get(name)) { u.searchParams.set(name, attr[name]); changed = true; }
        }
        if (!u.searchParams.get("utm_content")) { u.searchParams.set("utm_content", "discovery-embed " + window.location.pathname.slice(0, 80)); changed = true; }
        if (changed) frames[j].setAttribute("src", u.toString());
      } catch (e) {}
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { fillForm(); tagCalendly(); tagBookingFrames(); });
  } else { fillForm(); tagCalendly(); tagBookingFrames(); }
})();
