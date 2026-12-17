/* One durable path from launchforte.com into the Launch Forte GHL location (card lgk0VSQh).
 *
 * Both lead forms (homepage quick-contact and /contact, via submission-created.js)
 * and both booking paths (hosted Audit link and embedded Discovery widget, via
 * booking-source.js) post here. The receiver is the n8n workflow
 * "LF: website lead and booking source to GHL (card lgk0VSQh)", which upserts or
 * tags the GHL contact, writes one attribution note per submission or booking
 * (deduplicated by submission id or contact and booking reference), and answers
 * with a JSON receipt.
 *
 *   200 {ok:true, receipt, contact_id, deduped}  delivered (or already delivered)
 *   400 {ok:false, retry:false}                  payload refused, do not retry
 *   502 {ok:false, retry:true}                   CRM write failed, retry
 *
 * Environment (Netlify > Site configuration > Environment variables):
 *   LEAD_SOURCE_WEBHOOK_URL  optional override of the receiver URL below.
 *   LEAD_SOURCE_DISABLED     "1" turns delivery off without a deploy.
 */

const DEFAULT_URL = "https://launchforte.app.n8n.cloud/webhook/lfsrc-H26VQjCGyE4NWK5vDUUJtonV";
const ATTEMPTS = 3;
// Netlify synchronous functions stop at 10 seconds. Every request and wait fits inside this budget,
// leaving time for the failure alert (card lgk0VSQh).
const BUDGET_MS = 8500;
const REQUEST_TIMEOUT_MS = 6000; // live receipt timing Dec 17: 0.9s to 4.9s (first call after publish)

const CONTACT_ID = /^[A-Za-z0-9]{10,40}$/;

// The key the receiver must echo: one per form submission, one per contact and appointment.
function expectedKeyPrefix(payload) {
    if (payload.kind === "form") return "lead-src|form|" + String(payload.submission_id || "");
    if (payload.kind === "booking") return "lead-src|booking|" + String(payload.contact_id || "") + "|";
    return "";
}

// Empty string when the receipt proves this payload reached a CRM record; otherwise the reason.
function receiptProblem(payload, body) {
    if (!body.receipt || !String(body.receipt).trim()) return "blank receipt";
    if (!CONTACT_ID.test(String(body.contact_id || ""))) return "missing or malformed contact id";
    const prefix = expectedKeyPrefix(payload);
    const key = String(body.key || "");
    if (!prefix || (payload.kind === "form" ? key !== prefix : key.indexOf(prefix) !== 0)) return "receipt key does not match this submission";
    if (payload.kind === "booking") {
        if (String(body.contact_id) !== String(payload.contact_id)) return "receipt contact does not match the booking contact";
        const appt = String(body.appointment_id || "").trim();
        if (!/^[A-Za-z0-9_-]{6,60}$/.test(appt)) return "booking receipt has no verified appointment";
        // The key names exactly this contact and this verified appointment, nothing else.
        if (key !== prefix + appt) return "receipt key does not name the verified appointment";
    }
    return "";
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function deliver(payload, opts) {
    const o = opts || {};
    const doFetch = o.fetch || fetch;
    const wait = o.sleep || sleep;
    const url = o.url || process.env.LEAD_SOURCE_WEBHOOK_URL || DEFAULT_URL;
    const now = o.now || Date.now;
    const budget = o.budgetMs || BUDGET_MS;
    const started = now();
    const left = () => budget - (now() - started);
    if (process.env.LEAD_SOURCE_DISABLED === "1" && !o.url) return { ok: false, skipped: true, attempts: 0, error: "disabled" };

    let last = { ok: false, attempts: 0, error: "not attempted" };
    for (let i = 1; i <= ATTEMPTS; i++) {
        const timeout = Math.min(o.requestTimeoutMs || REQUEST_TIMEOUT_MS, left());
        if (timeout < 500) { last = Object.assign({}, last, { error: "time budget spent: " + last.error }); break; }
        const ctrl = typeof AbortController === "function" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null;
        try {
            const resp = await doFetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-LF-Attempt": String(i), "X-LF-Timeout-Ms": String(timeout) },
                body: JSON.stringify(payload),
                signal: ctrl ? ctrl.signal : undefined,
            });
            let body = {};
            try { body = await resp.json(); } catch (e) {}
            if (resp.status === 200 && body && body.ok) {
                const bad = receiptProblem(payload, body);
                if (!bad) return { ok: true, attempts: i, receipt: String(body.receipt), contact_id: String(body.contact_id), key: String(body.key), appointment_id: String(body.appointment_id || ""), deduped: !!body.deduped, status: 200 };
                // A 200 without a receipt tied to this submission and CRM record is not a delivery (card lgk0VSQh).
                last = { ok: false, attempts: i, status: 200, error: "unverified receipt: " + bad };
            } else {
                last = { ok: false, attempts: i, status: resp.status, error: (body && body.error) || ("HTTP " + resp.status) };
            }
            if (resp.status === 400 || (body && body.retry === false)) return last; // refused, never retried
        } catch (err) {
            last = { ok: false, attempts: i, error: (err && err.name === "AbortError") ? "request timed out after " + timeout + "ms" : ((err && err.message) || "network error") };
        } finally {
            if (timer) clearTimeout(timer);
        }
        // Bookings wait longer: GHL can take a few seconds to show a new appointment (delayed identifiers).
        if (i < ATTEMPTS) {
            const pause = payload.kind === "booking" ? 1000 * Math.pow(2.5, i - 1) : 500 * Math.pow(3, i - 1); // forms 0.5s, 1.5s; bookings 1s, 2.5s
            if (left() - pause < 1500) { last = Object.assign({}, last, { error: "time budget spent: " + last.error }); break; }
            await wait(pause);
        }
    }
    return last;
}

// Structured first touch from a Netlify Forms submission. Blank stays blank (unknown).
function formPayload(form, data, submissionId) {
    const d = data || {};
    const v = (k) => (d[k] == null ? "" : String(d[k]).trim());
    return {
        kind: "form", form, submission_id: String(submissionId || ""),
        name: v("name"), email: v("email"), company: v("company"), phone: v("phone"), topic: v("topic"), message: v("message").slice(0, 2000),
        utm_source: v("utm_source"), utm_medium: v("utm_medium"), utm_campaign: v("utm_campaign"), utm_term: v("utm_term"),
        gclid: v("gclid"), landing: v("landing"), referrer: v("referrer"), ga_client_id: v("ga_client_id"),
        page: form === "quick-contact" ? "/" : "/contact", came_from: v("came_from"),
        last_touch: v("last_touch").slice(0, 300),
    };
}

module.exports = { deliver, formPayload, receiptProblem, DEFAULT_URL, BUDGET_MS };
