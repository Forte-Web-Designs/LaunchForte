/* Contact form validator.
 *
 * The form on /contact.html posts here instead of directly to Netlify Forms.
 * This function checks that name, email, and message are actually filled in
 * (Netlify does not enforce HTML5 required attributes server side), then
 * forwards the submission to Netlify Forms so it lands in the dashboard and
 * the email notification. Empty and malformed submissions get a 400 and never
 * reach the inbox.
 *
 * The form on /contact.html still carries data-netlify="true" so Netlify
 * registers the "contact" form schema at build time. This function submits
 * to that form server-to-server, which is a documented pattern.
 *
 * Bots that skip client validation (they submit raw POSTs to fingerprint
 * endpoints) now get a 400 and, if they retry, keep getting 400s. Real
 * visitors submit the same form with the same fields; the only difference
 * is the intermediate hop through this function.
 */

const MIN_NAME_LEN    = 2;
const MIN_MESSAGE_LEN = 10;
const EMAIL_PATTERN   = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Netlify Forms submissions are captured when a POST hits any URL on the
// site with the right form-name field. Root is the safest target since it
// definitely exists and is not a redirect.
const FORWARD_URL = "https://launchforte.com/";

function parseFormBody(body, contentType) {
    // Native <form> submits are application/x-www-form-urlencoded.
    // Accept application/json too in case someone wires a JS submit later.
    if (contentType && contentType.indexOf("application/json") !== -1) {
        try { return JSON.parse(body || "{}"); } catch (e) { return {}; }
    }
    const out = {};
    const params = new URLSearchParams(body || "");
    for (const [k, v] of params.entries()) out[k] = v;
    return out;
}

function bad(reason) {
    return {
        statusCode: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
        body: reason,
    };
}

exports.handler = async (event) => {
    if (event.httpMethod !== "POST") {
        return { statusCode: 405, body: "Method Not Allowed" };
    }

    const fields = parseFormBody(event.body, event.headers["content-type"] || event.headers["Content-Type"]);

    // Honeypot: bot-field must be empty. Real humans never see this field.
    if (fields["bot-field"]) return bad("Rejected.");

    // Required fields
    const name    = (fields.name || "").trim();
    const email   = (fields.email || "").trim();
    const message = (fields.message || "").trim();

    if (name.length < MIN_NAME_LEN)         return bad("Name is required.");
    if (!EMAIL_PATTERN.test(email))         return bad("Email is required.");
    if (message.length < MIN_MESSAGE_LEN)   return bad("Message is required.");

    // Rebuild the payload for Netlify Forms in the order the notification
    // email should read: who, how to reach them, what they need, then one
    // tracking line. Blank optional fields are left out so the email has no
    // empty rows. "subject" becomes the email's subject line (the form's
    // hidden subject input carries data-remove-prefix).
    const val = (k) => String(fields[k] || "").trim();
    const company = val("company");
    let cameFrom = val("came_from");
    if (!cameFrom) {
        // Visitors with an older cached attribution.js still send utm_* fields.
        const bits = [];
        if (val("gclid")) bits.push("Google Ads click");
        else if (val("utm_source")) bits.push(val("utm_source"));
        if (val("utm_campaign")) bits.push("campaign " + val("utm_campaign"));
        if (val("landing")) bits.push("first page " + val("landing"));
        cameFrom = bits.join(" \u00b7 ") || "Direct visit";
    }
    const topic = val("topic") || val("subject_topic");

    const forwarded = new URLSearchParams();
    forwarded.set("form-name", "contact");
    forwarded.set("subject", "New quote request: " + name + (company ? " (" + company + ")" : ""));
    forwarded.set("name", name);
    forwarded.set("email", email);
    if (company)        forwarded.set("company", company);
    if (val("phone"))   forwarded.set("phone", val("phone"));
    if (topic)          forwarded.set("topic", topic);
    forwarded.set("message", message);
    forwarded.set("came_from", cameFrom);
    // Structured first touch, kept as separate fields so the CRM record carries
    // source, landing page, referrer, UTMs and click id. Blank means unknown.
    for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "gclid", "landing", "referrer"]) {
        if (val(k)) forwarded.set(k, val(k).slice(0, 300));
    }

    try {
        const clientIp = event.headers["x-nf-client-connection-ip"]
                      || event.headers["x-forwarded-for"]
                      || "";
        const userAgent = event.headers["user-agent"] || "";

        const resp = await fetch(FORWARD_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                // Forward the real client's identity so Netlify Forms captures
                // it on the submission record instead of the function's own IP.
                "X-Forwarded-For": clientIp,
                "User-Agent":      userAgent,
            },
            body: forwarded.toString(),
        });

        if (!resp.ok && resp.status !== 200 && resp.status !== 302) {
            return {
                statusCode: 502,
                headers: { "Content-Type": "text/plain; charset=utf-8" },
                body: "Upstream form submission failed.",
            };
        }
    } catch (err) {
        return {
            statusCode: 502,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
            body: "Could not reach the form endpoint.",
        };
    }

    // Optional CRM handoff. GHL_LEAD_WEBHOOK_URL is the inbound webhook of the
    // existing Launch Forte GHL workflow (owner #506). When it is not set this
    // does nothing, and a failure here never affects the visitor.
    const ghlUrl = process.env.GHL_LEAD_WEBHOOK_URL;
    if (ghlUrl) {
        try {
            await fetch(ghlUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name, email, phone: val("phone"), company, topic, message,
                    form: "contact",
                    came_from: cameFrom,
                    utm_source: val("utm_source"), utm_medium: val("utm_medium"),
                    utm_campaign: val("utm_campaign"), utm_term: val("utm_term"),
                    gclid: val("gclid"), landing_page: val("landing"), referrer: val("referrer"),
                }),
            });
        } catch (err) { console.error("contact: GHL handoff failed", err && err.message); }
    }

    // Success. Redirect the visitor to a thank-you view. Matches the
    // conventional Netlify Forms success behavior.
    return {
        statusCode: 303,
        headers: { Location: "/contact.html?sent=1" },
        body: "",
    };
};
