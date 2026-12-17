/* Booking first touch to the CRM (card lgk0VSQh).
 *
 * The GHL booking widget is an iframe, so GoHighLevel records every website
 * booking as "Direct traffic". attribution.js already knows the visitor's first
 * touch and, once the widget reports the booking, the GHL contact id. It posts
 * both here (navigator.sendBeacon), and this function hands them to the same
 * durable CRM path the lead forms use (netlify/lib/crm-delivery.js). The
 * receiver only accepts a contact in the Launch Forte location created in the
 * last 72 hours, and writes one note per contact and booking reference.
 *
 * Always answers 204 to the browser: the visitor's booking never depends on it.
 */

const { deliver } = require("../lib/crm-delivery");

const ALLOWED_ORIGINS = /^https:\/\/(www\.)?launchforte\.com$|^https:\/\/[a-z0-9-]+--launchforte\.netlify\.app$/;
const FIELDS = ["contact_id", "booking_ref", "calendar", "embed", "page", "utm_source", "utm_medium", "utm_campaign", "utm_term", "gclid", "landing", "referrer", "ga_client_id", "last_touch"];

async function handle(event, deps) {
    const dx = deps || {};
    if (event.httpMethod !== "POST") return { statusCode: 405, body: "" };
    const origin = (event.headers && (event.headers.origin || event.headers.Origin)) || "";
    if (origin && !ALLOWED_ORIGINS.test(origin)) return { statusCode: 204, body: "" };

    let b = {};
    try { b = JSON.parse(event.body || "{}"); } catch (e) { return { statusCode: 204, body: "" }; }
    const out = { kind: "booking" };
    for (const k of FIELDS) out[k] = b[k] == null ? "" : String(b[k]).trim().slice(0, 300);
    if (!/^[A-Za-z0-9]{10,40}$/.test(out.contact_id)) return { statusCode: 204, body: "" };
    // The browser id alone never updates a contact: the receiver must find this contact's new appointment.
    if (!out.booking_ref) out.booking_ref = "unref";

    const r = await deliver(out, { fetch: dx.fetch, sleep: dx.sleep });
    if (r.ok) console.log("booking-source: CRM receipt " + r.receipt + " contact " + out.contact_id + (r.deduped ? " (duplicate)" : "") + " after " + r.attempts + " attempt(s)");
    else if (!r.skipped) {
        console.error("booking-source: CRM delivery FAILED for contact " + out.contact_id + " after " + r.attempts + " attempt(s): " + r.error);
        // Visible failure, independent of the booking itself (GHL already booked it and sent its own confirmation).
        const key = process.env.RESEND_API_KEY;
        if (key) {
            try {
                await (dx.fetch || fetch)("https://api.resend.com/emails", {
                    method: "POST",
                    headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
                    body: JSON.stringify({
                        from: process.env.LEAD_EMAIL_FROM || "Launch Forte Leads <onboarding@resend.dev>",
                        to: [process.env.LEAD_EMAIL_TO || "seth@launchforte.com"],
                        subject: "[Booking source not in CRM] contact " + out.contact_id,
                        text: "A website booking was made but its first touch did not reach GoHighLevel.\n\nContact: " + out.contact_id + "\nCalendar: " + out.calendar + "\nBooking reference: " + out.booking_ref + "\nSource: " + (out.utm_source || "UNKNOWN") + " / " + (out.utm_medium || "UNKNOWN") + "\nError: " + r.error + "\nAttempts: " + r.attempts + "\n\nThe appointment itself is unaffected. Card lgk0VSQh.",
                    }),
                });
            } catch (e) { console.error("booking-source: failure alert could not be sent", e && e.message); }
        }
    }
    return { statusCode: 204, headers: { "X-LF-Receipt": r.receipt || "", "X-LF-Delivered": r.ok ? "1" : "0" }, body: "" };
}

exports.handle = handle;
exports.handler = (event) => handle(event);
