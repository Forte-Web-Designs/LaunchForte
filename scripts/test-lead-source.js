/* Fixture replay for card lgk0VSQh: lead forms and bookings to the CRM path.
 * Run: node scripts/test-lead-source.js
 * No network: every external call is a recorded fake. Fixtures are sanitized (example.com, fake ids).
 */
const assert = require("assert");
const path = require("path");
const fs = require("fs");
const vm = require("vm");

const sub = require("../netlify/functions/submission-created.js");
const booking = require("../netlify/functions/booking-source.js");
const { deliver } = require("../netlify/lib/crm-delivery.js");

const results = [];
function rec(name, fn) { return fn().then(() => results.push({ case: name, result: "PASS" })).catch((e) => { results.push({ case: name, result: "FAIL", error: e.message }); }); }

function resp(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) }; }
function fakeNet(crmSeq, resendStatus) {
    const calls = { crm: [], resend: [] };
    let i = 0;
    const f = async (url, init) => {
        if (String(url).includes("api.resend.com")) { calls.resend.push(JSON.parse(init.body)); return resp(resendStatus || 200, { id: "re_1" }); }
        calls.crm.push(JSON.parse(init.body));
        let step = crmSeq[Math.min(i++, crmSeq.length - 1)];
        if (step === "throw") throw new Error("ECONNRESET");
        if (step === "timeout") throw new Error("The operation was aborted due to timeout");
        if (typeof step === "function") step = step(JSON.parse(init.body));
        return resp(step.status, step.body);
    };
    return { f, calls };
}
const noSleep = async () => {};
function netlifyEvent(form, data, id) { return { body: JSON.stringify({ payload: { form_name: form, id, created_at: "2026-12-17T17:00:00Z", data: Object.assign({ "form-name": form }, data) } }) }; }

const CONTACT = { name: "Dana Fixture", email: "dana.fixture@example.com", company: "Fixture Accounting", topic: "CRM and accounting integration", message: "We need QuickBooks and HubSpot to talk.", came_from: "google (organic) · first page /accounting-system-integrations", utm_source: "google", utm_medium: "organic", landing: "/accounting-system-integrations", referrer: "https://www.google.com/", ga_client_id: "111.222" };
const QUICK = { name: "Lee Fixture", email: "lee.fixture@example.com", message: "Need a quote for n8n work.", came_from: "chatgpt.com · first page /n8n-automation-consultant", utm_source: "chatgpt.com", utm_medium: "referral", landing: "/n8n-automation-consultant", referrer: "https://chatgpt.com/", ga_client_id: "333.444" };
const TEST = { name: "FORTRESS TEST lgk0VSQh", email: "seth+fortresstest@launchforte.com", message: "controlled fixture, not a lead", utm_source: "fortress_test", utm_medium: "qa", utm_campaign: "lgk0VSQh" };
// A verifiable receipt: execution id, the CRM contact id and the key tied to this submission or booking.
const keyFor = (p, appt) => p.kind === "form" ? "lead-src|form|" + p.submission_id : "lead-src|booking|" + p.contact_id + "|" + appt;
const OK = (cid, dup, appt) => (p) => ({ status: 200, body: { ok: true, deduped: !!dup, receipt: "exec-" + (p.submission_id || p.booking_ref || "1"), contact_id: p.kind === "booking" ? p.contact_id : cid, key: keyFor(p, appt || "ApptFixture0000001"), appointment_id: p.kind === "booking" ? (appt || "ApptFixture0000001") : undefined } });

process.env.RESEND_API_KEY = "re_test_fixture";

(async () => {
    await rec("contact form: CRM gets structured first touch, email independent", async () => {
        const n = fakeNet([OK("FixtureCt0000001")]);
        const r = await sub.handle(netlifyEvent("contact", CONTACT, "sub-0001"), { fetch: n.f, sleep: noSleep });
        const out = JSON.parse(r.body);
        assert.strictEqual(out.email, "sent"); assert.strictEqual(out.crm.ok, true);
        const p = n.calls.crm[0];
        assert.deepStrictEqual([p.kind, p.form, p.submission_id, p.utm_source, p.utm_medium, p.landing, p.ga_client_id, p.page], ["form", "contact", "sub-0001", "google", "organic", "/accounting-system-integrations", "111.222", "/contact"]);
        assert.strictEqual(n.calls.resend.length, 1);
    });
    await rec("homepage quick-contact: same path, page /", async () => {
        const n = fakeNet([OK("FixtureCt0000002")]);
        const r = await sub.handle(netlifyEvent("quick-contact", QUICK, "sub-0002"), { fetch: n.f, sleep: noSleep });
        assert.strictEqual(JSON.parse(r.body).crm.ok, true);
        assert.deepStrictEqual([n.calls.crm[0].form, n.calls.crm[0].page, n.calls.crm[0].utm_source, n.calls.crm[0].referrer], ["quick-contact", "/", "chatgpt.com", "https://chatgpt.com/"]);
    });
    await rec("retry: two 502s then delivered on attempt 3", async () => {
        const fail = { status: 502, body: { ok: false, retry: true, error: "CRM write failed" } };
        const n = fakeNet([fail, "throw", OK("FixtureCt0000003")]);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0003"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.crm.ok, true); assert.strictEqual(r.crm.attempts, 3); assert.strictEqual(n.calls.crm.length, 3);
        assert.strictEqual(n.calls.resend.length, 1, "no failure alert when the retry succeeds");
    });
    await rec("failure visible: 3 failures send one [Lead not in CRM] alert, lead email still sent", async () => {
        const fail = { status: 502, body: { ok: false, retry: true, error: "CRM write failed" } };
        const n = fakeNet([fail, fail, fail]);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0004"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.crm.ok, false); assert.strictEqual(r.crm.attempts, 3); assert.strictEqual(r.email, "sent");
        const alerts = n.calls.resend.filter((m) => /^\[Lead not in CRM\]/.test(m.subject));
        assert.strictEqual(alerts.length, 1); assert.ok(/sub-0004/.test(alerts[0].text));
        assert.deepStrictEqual(alerts[0].to, ["seth@launchforte.com"]);
    });
    await rec("refused payload (400) is not retried", async () => {
        const n = fakeNet([{ status: 400, body: { ok: false, retry: false, error: "form needs submission_id" } }]);
        const r = await deliver({ kind: "form" }, { fetch: n.f, sleep: noSleep, url: "https://example.invalid/x" });
        assert.strictEqual(r.ok, false); assert.strictEqual(r.attempts, 1);
    });
    await rec("email outage does not block CRM delivery", async () => {
        const n = fakeNet([OK("FixtureCt0000006")], 500);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0006"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.email, "failed"); assert.strictEqual(r.crm.ok, true);
    });
    await rec("duplicate delivery returns deduped receipt", async () => {
        const n = fakeNet([OK("FixtureCt0000001", true)]);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0001"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.crm.ok, true); assert.strictEqual(r.crm.deduped, true);
    });
    await rec("test traffic is passed with its markers so the receiver tags lf-test", async () => {
        const n = fakeNet([OK("FixtureCt0000008")]);
        await sub.handle(netlifyEvent("quick-contact", TEST, "sub-0008"), { fetch: n.f, sleep: noSleep });
        assert.strictEqual(n.calls.crm[0].utm_source, "fortress_test"); assert.ok(/\+fortresstest@/.test(n.calls.crm[0].email));
    });
    await rec("non lead forms are ignored", async () => {
        const n = fakeNet([OK("x")]);
        const r = await sub.handle(netlifyEvent("newsletter", { email: "a@example.com" }, "sub-0009"), { fetch: n.f, sleep: noSleep });
        assert.strictEqual(r.body, "not a lead form"); assert.strictEqual(n.calls.crm.length, 0);
    });
    await rec("booking beacon: valid contact delivered with first touch", async () => {
        const n = fakeNet([OK("FixtureBook000001")]);
        const ev = { httpMethod: "POST", headers: { origin: "https://launchforte.com" }, body: JSON.stringify({ contact_id: "FixtureBook000001", booking_ref: "fp-abc123", calendar: "launchforte-call", embed: "iframe", page: "/", utm_source: "google", utm_medium: "cpc", utm_campaign: "LF Accounting Integrations Search", gclid: "Cj0Kfixture", landing: "/accounting-system-integrations", ga_client_id: "333.444" }) };
        const r = await booking.handle(ev, { fetch: n.f, sleep: noSleep });
        assert.strictEqual(r.statusCode, 204); assert.strictEqual(r.headers["X-LF-Delivered"], "1");
        assert.deepStrictEqual([n.calls.crm[0].kind, n.calls.crm[0].contact_id, n.calls.crm[0].gclid], ["booking", "FixtureBook000001", "Cj0Kfixture"]);
    });
    await rec("booking beacon: foreign origin and bad contact id never reach the CRM", async () => {
        const n = fakeNet([OK("x")]);
        await booking.handle({ httpMethod: "POST", headers: { origin: "https://evil.example" }, body: JSON.stringify({ contact_id: "FixtureBook000001" }) }, { fetch: n.f, sleep: noSleep });
        await booking.handle({ httpMethod: "POST", headers: { origin: "https://launchforte.com" }, body: JSON.stringify({ contact_id: "x'; drop" }) }, { fetch: n.f, sleep: noSleep });
        assert.strictEqual(n.calls.crm.length, 0);
    });
    await rec("attribution.js: GHL booking message posts the stored first touch and GA client id", async () => {
        const src = fs.readFileSync(path.join(__dirname, "../site/attribution.js"), "utf8");
        const listeners = {}; const beacons = []; const dl = [];
        const store = { lf_attr_v1: JSON.stringify({ at: Date.now(), landing: "/accounting-system-integrations", referrer: "https://www.google.com/", utm_source: "google", utm_medium: "cpc", utm_campaign: "LF Accounting Integrations Search", gclid: "Cj0Kfixture" }) };
        const ss = {};
        const win = {
            location: { search: "", pathname: "/", host: "launchforte.com", hostname: "launchforte.com" },
            localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } },
            sessionStorage: { getItem: (k) => ss[k] || null, setItem: (k, v) => { ss[k] = v; } },
            addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
            dataLayer: dl,
        };
        const doc = { referrer: "", readyState: "complete", cookie: "_ga=GA1.1.555666.777888", querySelectorAll: () => [], addEventListener: () => {} };
        const ctx = { window: win, document: doc, navigator: { sendBeacon: (u, blob) => { beacons.push({ u, blob }); return true; } }, Blob: function (parts) { this.text = parts.join(""); }, URL, URLSearchParams, JSON, Date, String, Math, fetch: () => Promise.resolve() };
        vm.runInNewContext(src, ctx);
        const fire = (data) => listeners.message.forEach((fn) => fn({ origin: "https://api.leadconnectorhq.com", data }));
        fire(["set-sticky-contacts", "_ud", JSON.stringify({ id: "FixtureBook000001" })]);
        fire(["msgsndr-booking-complete", { fingerprint: "fp-abc123", calendarId: "cal-1" }]);
        fire(["msgsndr-booking-complete", { fingerprint: "fp-abc123", calendarId: "cal-1" }]); // repeated widget message
        assert.strictEqual(beacons.length, 1, "one beacon per booking");
        const b = JSON.parse(beacons[0].blob.text);
        assert.strictEqual(beacons[0].u, "/.netlify/functions/booking-source");
        assert.deepStrictEqual([b.contact_id, b.utm_source, b.utm_medium, b.gclid, b.landing, b.ga_client_id], ["FixtureBook000001", "google", "cpc", "Cj0Kfixture", "/accounting-system-integrations", "555666.777888"]);
        assert.strictEqual(win.dataLayer.filter((e) => e.event === "ghl_booking_complete").length, 1);
    });

    // ---- Staged fixes after checkpoint 2 (Architect continuation cee0ab11): verified receipts, assisted touch, hosted and embedded bookings.
    function sandbox(opts) {
        const src = fs.readFileSync(path.join(__dirname, "../site/attribution.js"), "utf8");
        const listeners = {}; const beacons = []; const dl = []; const timers = [];
        const store = Object.assign({}, opts.store || {}); const ss = {};
        const links = (opts.links || []).map((href) => { const l = { href, _h: {}, addEventListener: (t, fn) => { l._h[t] = fn; } }; return l; });
        const inputs = {};
        const form = { querySelector: (sel) => { const m = /name="([^"]+)"/.exec(sel); const n = m && m[1]; if (!opts.form || !n) return null; return inputs[n] = inputs[n] || { value: "" }; } };
        const win = {
            location: { search: opts.search || "", pathname: opts.path || "/", host: "launchforte.com", hostname: "launchforte.com" },
            localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } },
            sessionStorage: { getItem: (k) => ss[k] || null, setItem: (k, v) => { ss[k] = v; } },
            addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); }, dataLayer: dl,
        };
        const doc = { referrer: opts.referrer || "", readyState: "complete", cookie: opts.cookie || "", addEventListener: () => {},
            querySelectorAll: (q) => /^a\[/.test(q) ? links : (/#contact-form/.test(q) && opts.form ? [form] : []) };
        const ctx = { window: win, document: doc, navigator: { sendBeacon: (u, blob) => { beacons.push(JSON.parse(blob.text)); return true; } }, Blob: function (parts) { this.text = parts.join(""); }, URL, URLSearchParams, JSON, Date, String, Math, setTimeout: (fn) => timers.push(fn), fetch: () => Promise.resolve() };
        vm.runInNewContext(src, ctx);
        return { store, beacons, dl, links, inputs, timers, fire: (data) => listeners.message.forEach((fn) => fn({ origin: "https://api.leadconnectorhq.com", data })), win };
    }
    const DAY = 864e5;
    await rec("receipt: a 200 with a blank receipt or no contact id is not a delivery, retried then visible", async () => {
        const blank = { status: 200, body: { ok: true, receipt: "", contact_id: "" } };
        const n = fakeNet([blank, blank, blank]);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0101"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.crm.ok, false); assert.strictEqual(r.crm.attempts, 3); assert.ok(/unverified receipt/.test(r.crm.error));
        assert.strictEqual(n.calls.resend.filter((m) => /^\[Lead not in CRM\]/.test(m.subject)).length, 1); assert.strictEqual(r.email, "sent");
    });
    await rec("receipt: a receipt for another submission is refused", async () => {
        const wrong = { status: 200, body: { ok: true, receipt: "exec-9", contact_id: "FixtureCt0000009", key: "lead-src|form|sub-9999" } };
        const n = fakeNet([wrong, OK("FixtureCt0000102")]);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0102"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.crm.ok, true); assert.strictEqual(r.crm.attempts, 2); assert.strictEqual(r.crm.receipt, "exec-sub-0102");
    });
    await rec("timeout then delivered; duplicate retry returns the same verified key", async () => {
        const n = fakeNet(["timeout", OK("FixtureCt0000103")]);
        const r = JSON.parse((await sub.handle(netlifyEvent("quick-contact", QUICK, "sub-0103"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.crm.ok, true); assert.strictEqual(r.crm.attempts, 2);
        const d = fakeNet([OK("FixtureCt0000103", true)]);
        const r2 = JSON.parse((await sub.handle(netlifyEvent("quick-contact", QUICK, "sub-0103"), { fetch: d.f, sleep: noSleep })).body);
        assert.strictEqual(r2.crm.deduped, true); assert.strictEqual(r2.crm.ok, true);
    });
    await rec("timeout on every attempt: visible failure, lead email independent", async () => {
        const n = fakeNet(["timeout", "timeout", "timeout"]);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0104"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.crm.ok, false); assert.strictEqual(r.email, "sent");
        assert.strictEqual(n.calls.resend.filter((m) => /^\[Lead not in CRM\]/.test(m.subject)).length, 1);
    });
    await rec("booking receipt without a verified appointment is not a delivery", async () => {
        const noAppt = (p) => ({ status: 200, body: { ok: true, receipt: "exec-b", contact_id: p.contact_id, key: "lead-src|booking|" + p.contact_id + "|unref" } });
        const n = fakeNet([noAppt, noAppt, noAppt]);
        const r = await deliver({ kind: "booking", contact_id: "FixtureBook000001", booking_ref: "fp-1" }, { fetch: n.f, sleep: noSleep, url: "https://example.invalid/x" });
        assert.strictEqual(r.ok, false); assert.ok(/no verified appointment/.test(r.error));
    });
    await rec("booking delayed appointment: first attempt 502 (not visible yet), then verified", async () => {
        const n = fakeNet([{ status: 502, body: { ok: false, retry: true, error: "appointment not visible yet" } }, OK(null, false, "ApptFixture0000002")]);
        const waits = [];
        const r = await deliver({ kind: "booking", contact_id: "FixtureBook000002", booking_ref: "fp-2" }, { fetch: n.f, sleep: async (ms) => waits.push(ms), url: "https://example.invalid/x" });
        assert.strictEqual(r.ok, true); assert.strictEqual(r.appointment_id, "ApptFixture0000002"); assert.deepStrictEqual(waits, [1000]);
    });
    await rec("attribution: organic then paid keeps organic first and paid as the assisting touch", async () => {
        const st = { lf_attr_v1: JSON.stringify({ at: Date.now() - 3 * DAY, landing: "/crm-integration-dallas-fort-worth", referrer: "https://www.google.com/", utm_source: "www.google.com", utm_medium: "referral" }) };
        const sb = sandbox({ store: st, search: "?utm_source=google&utm_medium=cpc&utm_campaign=LF%20Accounting%20Integrations%20Search&gclid=Cj0Kfix", path: "/accounting-system-integrations", form: true });
        const first = JSON.parse(sb.store.lf_attr_v1), last = JSON.parse(sb.store.lf_attr_last_v1);
        assert.strictEqual(first.utm_source, "www.google.com"); assert.strictEqual(first.landing, "/crm-integration-dallas-fort-worth");
        assert.deepStrictEqual([last.utm_source, last.utm_medium, last.gclid], ["google", "cpc", "Cj0Kfix"]);
        assert.strictEqual(sb.inputs.utm_source.value, "www.google.com"); assert.strictEqual(sb.inputs.last_touch.value, "google|cpc|LF Accounting Integrations Search|gclid|/accounting-system-integrations");
    });
    await rec("attribution: paid then organic keeps paid first and organic as the assisting touch", async () => {
        const st = { lf_attr_v1: JSON.stringify({ at: Date.now() - 2 * DAY, landing: "/accounting-system-integrations", referrer: "", utm_source: "google", utm_medium: "cpc", gclid: "Cj0Kfix" }) };
        const sb = sandbox({ store: st, referrer: "https://www.google.com/", path: "/", form: true });
        assert.strictEqual(JSON.parse(sb.store.lf_attr_v1).gclid, "Cj0Kfix");
        assert.strictEqual(sb.inputs.utm_medium.value, "cpc"); assert.strictEqual(sb.inputs.gclid.value, "Cj0Kfix");
        assert.strictEqual(sb.inputs.last_touch.value, "www.google.com|referral|||/");
    });
    await rec("attribution: unknown stays blank (no first touch data, no assisting touch)", async () => {
        const sb = sandbox({ path: "/contact", form: true });
        assert.strictEqual(sb.inputs.utm_source.value, ""); assert.strictEqual(sb.inputs.last_touch.value, ""); assert.strictEqual(sb.inputs.ga_client_id.value, "");
        assert.strictEqual(sb.store.lf_attr_last_v1, undefined);
    });
    await rec("hosted Audit link carries utm, gclid, audit-hosted label and the GA client id at click", async () => {
        const st = { lf_attr_v1: JSON.stringify({ at: Date.now(), landing: "/accounting-system-integrations", utm_source: "google", utm_medium: "cpc", utm_campaign: "LF Accounting Integrations Search", gclid: "Cj0Kfix" }) };
        const sb = sandbox({ store: st, path: "/technology-partner", cookie: "_ga=GA1.1.900100.200300", links: ["https://api.leadconnectorhq.com/widget/bookings/launchforte-call"] });
        const l = sb.links[0];
        l._h.click({ currentTarget: l });
        const u = new URL(l.href);
        assert.deepStrictEqual([u.searchParams.get("utm_source"), u.searchParams.get("utm_medium"), u.searchParams.get("gclid"), u.searchParams.get("utm_content"), u.searchParams.get("lf_gcid")], ["google", "cpc", "Cj0Kfix", "audit-hosted /technology-partner", "900100.200300"]);
    });
    await rec("embedded Discovery: delayed contact id, two appointments for one contact, repeated message deduped", async () => {
        const st = { lf_attr_v1: JSON.stringify({ at: Date.now(), landing: "/", referrer: "https://www.google.com/", utm_source: "www.google.com", utm_medium: "referral" }) };
        const sb = sandbox({ store: st, cookie: "_ga=GA1.1.1.2" });
        sb.fire(["msgsndr-booking-complete", { fingerprint: "fp-A", calendarId: "cal-1" }]); // booking before the contact id
        assert.strictEqual(sb.beacons.length, 0, "waits for the contact id");
        sb.fire(["set-sticky-contacts", "_ud", JSON.stringify({ id: "FixtureExist00001" })]);
        assert.strictEqual(sb.beacons.length, 1); assert.strictEqual(sb.beacons[0].booking_ref, "fp-A");
        sb.fire(["msgsndr-booking-complete", { fingerprint: "fp-A", calendarId: "cal-1" }]); // widget repeats
        sb.fire(["msgsndr-booking-complete", { fingerprint: "fp-B", calendarId: "cal-1" }]); // second appointment, same contact
        assert.strictEqual(sb.beacons.length, 2); assert.deepStrictEqual(sb.beacons.map((b) => b.contact_id + "/" + b.booking_ref), ["FixtureExist00001/fp-A", "FixtureExist00001/fp-B"]);
        assert.strictEqual(sb.dl.filter((e) => e.event === "ghl_booking_complete").length, 2);
    });
    await rec("form payload carries the assisting touch separately from the first touch", async () => {
        const n = fakeNet([OK("FixtureCt0000110")]);
        await sub.handle(netlifyEvent("contact", Object.assign({}, CONTACT, { last_touch: "google|cpc|LF Accounting Integrations Search|gclid|/accounting-system-integrations" }), "sub-0110"), { fetch: n.f, sleep: noSleep });
        assert.deepStrictEqual([n.calls.crm[0].utm_source, n.calls.crm[0].last_touch], ["google", "google|cpc|LF Accounting Integrations Search|gclid|/accounting-system-integrations"]);
        assert.ok(!/last_touch|Last touch/.test(n.calls.resend[0].text), "the lead email stays readable");
    });

    // ---- Release preparation (Seth release decision cdb597d0, Dec 17 2026): exact appointment key, /contact last touch, bounded time.
    await rec("/contact validator passes the assisting touch through to Netlify (contact.js no longer drops last_touch)", async () => {
        const contactFn = require("../netlify/functions/contact.js");
        const sent = []; const saved = global.fetch;
        global.fetch = async (url, init) => { sent.push(String(init.body)); return { ok: true, status: 200 }; };
        try {
            const body = new URLSearchParams(Object.assign({}, CONTACT, { last_touch: "google|cpc|LF Accounting Integrations Search|gclid|/accounting-system-integrations" })).toString();
            const r = await contactFn.handler({ httpMethod: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
            assert.strictEqual(r.statusCode, 303);
        } finally { global.fetch = saved; }
        const fwd = Object.fromEntries(new URLSearchParams(sent[0]));
        assert.strictEqual(fwd.last_touch, "google|cpc|LF Accounting Integrations Search|gclid|/accounting-system-integrations");
        assert.deepStrictEqual([fwd.utm_source, fwd.ga_client_id, fwd["form-name"]], ["google", "111.222", "contact"]);
        // Netlify then calls submission-created with the same fields: the receiver payload keeps both touches apart.
        const n = fakeNet([OK("FixtureCt0000120")]);
        await sub.handle(netlifyEvent("contact", fwd, "sub-0120"), { fetch: n.f, sleep: noSleep });
        assert.deepStrictEqual([n.calls.crm[0].utm_source, n.calls.crm[0].utm_medium, n.calls.crm[0].last_touch.split("|")[1]], ["google", "organic", "cpc"]);
    });
    await rec("booking receipt naming a different appointment than it verified is refused, then a correct one is accepted", async () => {
        const wrong = (p) => ({ status: 200, body: { ok: true, receipt: "exec-w", contact_id: p.contact_id, key: "lead-src|booking|" + p.contact_id + "|ApptOther00000009", appointment_id: "ApptFixture0000003" } });
        const n = fakeNet([wrong, OK(null, false, "ApptFixture0000003")]);
        const r = await deliver({ kind: "booking", contact_id: "FixtureBook000003", booking_ref: "fp-3" }, { fetch: n.f, sleep: noSleep, url: "https://example.invalid/x" });
        assert.strictEqual(r.ok, true); assert.strictEqual(r.attempts, 2); assert.strictEqual(r.key, "lead-src|booking|FixtureBook000003|ApptFixture0000003");
    });
    await rec("ambiguous or stale appointment refused by the receiver (400) is never retried and raises the booking alert", async () => {
        const n = fakeNet([{ status: 400, body: { ok: false, retry: false, receipt: "exec-amb", error: "ambiguous: 2 unattributed new appointments on this calendar" } }]);
        const ev = { httpMethod: "POST", headers: { origin: "https://launchforte.com" }, body: JSON.stringify({ contact_id: "FixtureBook000004", booking_ref: "fp-4", calendar: "cal-1", utm_source: "google", utm_medium: "organic" }) };
        const r = await booking.handle(ev, { fetch: n.f, sleep: noSleep });
        assert.strictEqual(r.statusCode, 204); assert.strictEqual(r.headers["X-LF-Delivered"], "0");
        assert.strictEqual(n.calls.crm.length, 1, "refusal is not retried");
        assert.strictEqual(n.calls.resend.length, 1); assert.ok(/^\[Booking source not in CRM\]/.test(n.calls.resend[0].subject)); assert.ok(/ambiguous/.test(n.calls.resend[0].text));
    });
    await rec("a hanging receiver is cut off by the per request timeout and the total budget", async () => {
        const hang = (url, init) => new Promise((res, rej) => { init.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; rej(e); }); });
        const t0 = Date.now();
        const r = await deliver({ kind: "form", submission_id: "sub-0130", email: "a@example.com" }, { fetch: hang, sleep: (ms) => new Promise((x) => setTimeout(x, ms / 50)), url: "https://example.invalid/x", requestTimeoutMs: 120, budgetMs: 600 });
        const took = Date.now() - t0;
        assert.strictEqual(r.ok, false); assert.ok(/timed out|time budget/.test(r.error), r.error); assert.ok(took < 900, "took " + took + "ms");
    });
    await rec("worst case with real limits stays inside the Netlify 10 second window (simulated clock)", async () => {
        for (const kind of ["form", "booking"]) {
            let clock = 0; const now = () => clock; const timeouts = [];
            const slow = (url, init) => new Promise((res, rej) => { clock += Number(init.headers["X-LF-Timeout-Ms"]); timeouts.push(Number(init.headers["X-LF-Timeout-Ms"])); const e = new Error("aborted"); e.name = "AbortError"; rej(e); });
            const r = await deliver(kind === "form" ? { kind, submission_id: "sub-0140", email: "a@example.com" } : { kind, contact_id: "FixtureBook000005", booking_ref: "fp-5" }, { fetch: slow, sleep: async (ms) => { clock += ms; }, now, url: "https://example.invalid/x" });
            assert.strictEqual(r.ok, false); assert.ok(clock <= 8500, kind + " used " + clock + "ms"); assert.strictEqual(timeouts[0], 6000, "first attempt gets the full 6s");
        }
    });
    await rec("embedded Discovery: contact id arriving after the 8 second wait still sends one CRM beacon, GA4 event not doubled", async () => {
        const st = { lf_attr_v1: JSON.stringify({ at: Date.now(), landing: "/", referrer: "", utm_source: "google", utm_medium: "organic" }) };
        const sb = sandbox({ store: st, cookie: "_ga=GA1.1.7.8" });
        sb.fire(["msgsndr-booking-complete", { fingerprint: "fp-L", calendarId: "cal-2" }]);
        assert.strictEqual(sb.timers.length, 1); sb.timers[0]();                       // 8 seconds pass with no contact id
        assert.strictEqual(sb.beacons.length, 0); assert.strictEqual(sb.dl.filter((e) => e.event === "ghl_booking_complete").length, 1);
        assert.strictEqual(sb.dl.find((e) => e.event === "ghl_booking_complete").contact_id, "UNKNOWN");
        sb.fire(["set-sticky-contacts", "_ud", JSON.stringify({ id: "FixtureLate000001" })]); // late contact id
        assert.strictEqual(sb.beacons.length, 1); assert.deepStrictEqual([sb.beacons[0].contact_id, sb.beacons[0].booking_ref, sb.beacons[0].calendar], ["FixtureLate000001", "fp-L", "cal-2"]);
        assert.strictEqual(sb.dl.filter((e) => e.event === "ghl_booking_complete").length, 1, "GA4 booking counted once");
    });

    const out = { card: "lgk0VSQh", run_at: new Date().toISOString(), node: process.version, passed: results.filter((r) => r.result === "PASS").length, failed: results.filter((r) => r.result === "FAIL").length, results };
    if (process.env.LF_TEST_OUT) fs.writeFileSync(process.env.LF_TEST_OUT, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.failed ? 1 : 0);
})();
