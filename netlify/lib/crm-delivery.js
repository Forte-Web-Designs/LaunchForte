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

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function deliver(payload, opts) {
    const o = opts || {};
    const doFetch = o.fetch || fetch;
    const wait = o.sleep || sleep;
    const url = o.url || process.env.LEAD_SOURCE_WEBHOOK_URL || DEFAULT_URL;
    if (process.env.LEAD_SOURCE_DISABLED === "1" && !o.url) return { ok: false, skipped: true, attempts: 0, error: "disabled" };

    let last = { ok: false, attempts: 0, error: "not attempted" };
    for (let i = 1; i <= ATTEMPTS; i++) {
        try {
            const resp = await doFetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            let body = {};
            try { body = await resp.json(); } catch (e) {}
            if (resp.status === 200 && body && body.ok) {
                return { ok: true, attempts: i, receipt: body.receipt || "", contact_id: body.contact_id || "", deduped: !!body.deduped, status: 200 };
            }
            last = { ok: false, attempts: i, status: resp.status, error: (body && body.error) || ("HTTP " + resp.status) };
            if (resp.status === 400 || (body && body.retry === false)) return last; // refused, never retried
        } catch (err) {
            last = { ok: false, attempts: i, error: (err && err.message) || "network error" };
        }
        if (i < ATTEMPTS) await wait(500 * Math.pow(3, i - 1)); // 0.5s, 1.5s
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
    };
}

module.exports = { deliver, formPayload, DEFAULT_URL };
