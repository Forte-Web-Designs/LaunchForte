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
        const step = crmSeq[Math.min(i++, crmSeq.length - 1)];
        if (step === "throw") throw new Error("ECONNRESET");
        return resp(step.status, step.body);
    };
    return { f, calls };
}
const noSleep = async () => {};
function netlifyEvent(form, data, id) { return { body: JSON.stringify({ payload: { form_name: form, id, created_at: "2026-12-17T17:00:00Z", data: Object.assign({ "form-name": form }, data) } }) }; }

const CONTACT = { name: "Dana Fixture", email: "dana.fixture@example.com", company: "Fixture Accounting", topic: "CRM and accounting integration", message: "We need QuickBooks and HubSpot to talk.", came_from: "google (organic) · first page /accounting-system-integrations", utm_source: "google", utm_medium: "organic", landing: "/accounting-system-integrations", referrer: "https://www.google.com/", ga_client_id: "111.222" };
const QUICK = { name: "Lee Fixture", email: "lee.fixture@example.com", message: "Need a quote for n8n work.", came_from: "chatgpt.com · first page /n8n-automation-consultant", utm_source: "chatgpt.com", utm_medium: "referral", landing: "/n8n-automation-consultant", referrer: "https://chatgpt.com/", ga_client_id: "333.444" };
const TEST = { name: "FORTRESS TEST lgk0VSQh", email: "seth+fortresstest@launchforte.com", message: "controlled fixture, not a lead", utm_source: "fortress_test", utm_medium: "qa", utm_campaign: "lgk0VSQh" };
const OK = (cid, dup) => ({ status: 200, body: { ok: true, deduped: !!dup, receipt: "exec-1", contact_id: cid } });

process.env.RESEND_API_KEY = "re_test_fixture";

(async () => {
    await rec("contact form: CRM gets structured first touch, email independent", async () => {
        const n = fakeNet([OK("C1")]);
        const r = await sub.handle(netlifyEvent("contact", CONTACT, "sub-0001"), { fetch: n.f, sleep: noSleep });
        const out = JSON.parse(r.body);
        assert.strictEqual(out.email, "sent"); assert.strictEqual(out.crm.ok, true);
        const p = n.calls.crm[0];
        assert.deepStrictEqual([p.kind, p.form, p.submission_id, p.utm_source, p.utm_medium, p.landing, p.ga_client_id, p.page], ["form", "contact", "sub-0001", "google", "organic", "/accounting-system-integrations", "111.222", "/contact"]);
        assert.strictEqual(n.calls.resend.length, 1);
    });
    await rec("homepage quick-contact: same path, page /", async () => {
        const n = fakeNet([OK("C2")]);
        const r = await sub.handle(netlifyEvent("quick-contact", QUICK, "sub-0002"), { fetch: n.f, sleep: noSleep });
        assert.strictEqual(JSON.parse(r.body).crm.ok, true);
        assert.deepStrictEqual([n.calls.crm[0].form, n.calls.crm[0].page, n.calls.crm[0].utm_source, n.calls.crm[0].referrer], ["quick-contact", "/", "chatgpt.com", "https://chatgpt.com/"]);
    });
    await rec("retry: two 502s then delivered on attempt 3", async () => {
        const fail = { status: 502, body: { ok: false, retry: true, error: "CRM write failed" } };
        const n = fakeNet([fail, "throw", OK("C3")]);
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
        const n = fakeNet([OK("C6")], 500);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0006"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.email, "failed"); assert.strictEqual(r.crm.ok, true);
    });
    await rec("duplicate delivery returns deduped receipt", async () => {
        const n = fakeNet([OK("C1", true)]);
        const r = JSON.parse((await sub.handle(netlifyEvent("contact", CONTACT, "sub-0001"), { fetch: n.f, sleep: noSleep })).body);
        assert.strictEqual(r.crm.ok, true); assert.strictEqual(r.crm.deduped, true);
    });
    await rec("test traffic is passed with its markers so the receiver tags lf-test", async () => {
        const n = fakeNet([OK("C8")]);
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

    const out = { card: "lgk0VSQh", run_at: new Date().toISOString(), node: process.version, passed: results.filter((r) => r.result === "PASS").length, failed: results.filter((r) => r.result === "FAIL").length, results };
    if (process.env.LF_TEST_OUT) fs.writeFileSync(process.env.LF_TEST_OUT, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.failed ? 1 : 0);
})();
