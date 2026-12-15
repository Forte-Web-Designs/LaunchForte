"""Tests for the spec-driven proposal entry (card 535). Synthetic rule text with FIXTURE-style values: these prove behavior, they are not a source of prices."""
import json, os, subprocess, sys, tempfile, unittest, copy, datetime
# The Technology Partner page screenshots come from a blank test fixture here, never the live set (tp_page.load).
os.environ.setdefault("LF_TEST", "1")
os.environ.setdefault("LF_TP_PAGE_FIXTURE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tp_page_fixture"))
HERE = os.path.dirname(os.path.abspath(__file__))
SPEC = json.load(open(os.path.join(HERE, "examples", "ridgeline-spec.json")))

S2 = """## 2. The only rate card
| **Config** | x | **$250** |
| **Connection** | x | **$400** |
| **Judged** | x | **$700** |
| **Surface** | x | **$600** |
| **Risk** | x | **$800** |
| **Extra system** | x | **$300** |
## 3. next"""
S10 = "## 10. Technology Partner\n**Plan.** One plan, **$500 a month**, month to month.\n## 11. next"

M2 = """## 2. One rate table for every client and every channel
| Flow migrated | migration_flow | $25 |
| Page layout rebuilt | migration_page_layout | $100 |
| Page on an existing layout | migration_page | $25 |
| Form migrated | migration_form | $15 |
| Calendar migrated | migration_calendar | $25 |
## 3. next"""
MIG = {"sha12": "e73ce119f70e", "freshness": "LIVE", "section_2": M2}

def rules(**over):
    r = {"read_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
         "pricing": {"sha12": "bf40e201ea00", "freshness": "VERIFIED", "section_2": S2, "section_10": S10},
         "technology_partner_offer": {"sha12": "9f3961f5b8bf", "freshness": "LIVE"},
         "client_document_hard_rules": {"sha12": "ee99703ddff9", "freshness": "LIVE"}, "voice": {"freshness": "LIVE"}}
    r.update(over); return r

def run(spec, rl, tmp):
    sp, rp, out = [os.path.join(tmp, n) for n in ("spec.json", "rules.json", "out")]
    with open(sp, "w") as f: json.dump(spec, f)
    with open(rp, "w") as f: json.dump(rl, f)
    p = subprocess.run([sys.executable, os.path.join(HERE, "lf_proposal.py"), "--spec", sp, "--rules", rp, "--out", out], capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr, out

class T(unittest.TestCase):
    def go(self, spec=None, rl=None):
        self.tmp = tempfile.mkdtemp(); return run(spec or copy.deepcopy(SPEC), rl if rl is not None else rules(), self.tmp)

    def test_eligible_prospect_builds_priced_from_rules(self):
        c, o, out = self.go()
        self.assertIn(c, (0, 3), o)
        rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
        self.assertEqual(rep["investment"], 3 * 400 + 700 + 400 + 600 + 2 * 300)   # 3500, four client systems means two extra
        self.assertEqual(rep["milestones"], [1750, 1750])
        self.assertTrue(rep["plan_offered"]); self.assertEqual(rep["plan_price"], 500)
        self.assertEqual(rep["price_problems"], []); self.assertEqual(rep["word_check"]["hard_hits"], [])
        self.assertEqual(rep["financing"], "disabled")

    def test_ineligible_buyers_get_no_plan(self):
        for b in ({"status": "active_client", "platform": "direct"},
                  {"status": "prospect", "platform": "direct", "signed_agreement": True}, {"status": "opted_out", "platform": "direct"},
                  {"status": "unknown", "platform": "direct"}):
            s = copy.deepcopy(SPEC); s["buyer"] = dict(b, scope_approved=True)
            c, o, out = self.go(s)
            rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
            self.assertFalse(rep["plan_offered"], b); self.assertEqual(rep["price_problems"], [], (b, rep["price_problems"]))

    def test_missing_rules_fail_closed(self):
        for bad in ({}, {"pricing": {"sha12": "x", "freshness": "STALE", "section_2": S2, "section_10": S10}},
                    {"pricing": {"sha12": "x", "freshness": "LIVE", "section_2": S2, "section_10": "no plan here"}},
                    {"technology_partner_offer": {"sha12": "", "freshness": "LIVE"}},
                    {"read_at": "2020-01-01T00:00:00Z"}):
            rl = rules(**bad)
            if bad == {}: rl = {}
            c, o, _ = self.go(rl=rl)
            self.assertEqual(c, 2, (bad, o)); self.assertIn("REFUSED", o)

    def test_retired_plan_price_refused(self):
        rl = rules(); rl["pricing"]["section_10"] = S10.replace("$500", "$750")
        c, o, _ = self.go(rl=rl); self.assertEqual(c, 2, o)

    def test_typed_price_or_financing_or_missing_fact_refused(self):
        s = copy.deepcopy(SPEC); s["blocks"][0]["parts"][0]["price"] = 1
        self.assertEqual(self.go(s)[0], 2)
        s = copy.deepcopy(SPEC); s["financing"] = True
        self.assertEqual(self.go(s)[0], 2)
        s = copy.deepcopy(SPEC); del s["fill"]["[SITUATION TITLE]"]
        c, o, _ = self.go(s); self.assertEqual(c, 2); self.assertIn("SITUATION TITLE", o)

class T2(unittest.TestCase):
    def test_split_of_2750_and_unverified_voice_refuses_with_no_override(self):
        s = copy.deepcopy(SPEC); s["blocks"][1]["parts"][0] = {"label": "follow-up sequence", "kind": "config", "qty": 1}
        s["blocks"][1]["parts"].pop(1)   # 3 connections 1200 + config 250 + surface 600 = 2050? keep explicit below
        s["blocks"][1]["parts"].append({"label": "urgent rule", "kind": "judged", "qty": 1})   # 1200+250+700+600 = 2750
        s["systems"] = ["one", "two"]   # two systems, no extras
        rl = rules(); rl["voice"] = {"sha12": "e6110d3a755a", "freshness": "UNVERIFIED"}
        tmp = tempfile.mkdtemp(); c, o, _ = run(s, rl, tmp)
        self.assertEqual(c, 2); self.assertIn("Voice Rules is UNVERIFIED", o)
        self.assertFalse(os.path.exists(os.path.join(tmp, 'out')))

class T4(unittest.TestCase):
    def test_2750_total_splits_and_is_not_flagged_as_750(self):
        s = copy.deepcopy(SPEC); s["blocks"][1]["parts"] = [{"label": "follow-up sequence", "kind": "config", "qty": 1}, {"label": "urgent rule", "kind": "judged", "qty": 1}]
        s["systems"] = ["one", "two"]
        c, o, out = run(s, rules(), tempfile.mkdtemp())
        rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
        self.assertEqual((rep["investment"], rep["milestones"]), (2750, [1375, 1375]))
        self.assertEqual(rep["price_problems"], [])

class T5(unittest.TestCase):
    """Rule technology-partner-offer v3 (Seth Nov 23 2026): the Upwork exclusion is removed, so an Upwork buyer gets the plan like any eligible buyer."""
    def build(self, **buyer):
        s = copy.deepcopy(SPEC); s["buyer"] = dict({"status": "prospect", "platform": "upwork", "scope_approved": True, "upwork_first_contact_months": 0}, **buyer)
        c, o, out = run(s, rules(), tempfile.mkdtemp())
        rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
        return c, o, rep

    def test_dated_override_for_this_client_offers_the_plan_billed_on_upwork(self):
        ov = {"client": "Ridgeline Outfitters", "date": "2026-11-22", "source_ref": "account_thesis_event#0000", "scope": "this client only, billed on Upwork"}
        c, o, rep = self.build(seth_override=ov)
        self.assertIn(c, (0, 3), o)
        self.assertTrue(rep["plan_offered"]); self.assertEqual(rep["plan_price"], 500)
        self.assertEqual(rep["price_problems"], [])

    def test_upwork_buyer_without_any_override_gets_the_plan(self):
        good = {"client": "Ridgeline Outfitters", "date": "2026-11-22", "source_ref": "account_thesis_event#0000"}
        for ov in (None, dict(good, client="Someone Else"), {k: v for k, v in good.items() if k != "date"}):
            c, o, rep = self.build(seth_override=ov)
            self.assertTrue(rep["plan_offered"], ov); self.assertEqual(rep["plan_price"], 500)

    def test_upwork_buyer_over_24_months_is_treated_as_direct(self):
        c, o, rep = self.build(upwork_first_contact_months=30)
        self.assertTrue(rep["plan_offered"])

class T3(unittest.TestCase):
    def go(self, spec, rl=None):
        return run(spec, rl if rl is not None else rules(), tempfile.mkdtemp())

    def test_missing_inventory_scope_or_typed_extra_refused(self):
        s = copy.deepcopy(SPEC); del s["systems"]
        c, o, _ = self.go(s); self.assertEqual(c, 2); self.assertIn("systems inventory", o)
        s = copy.deepcopy(SPEC); del s["buyer"]["scope_approved"]
        c, o, _ = self.go(s); self.assertEqual(c, 2); self.assertIn("scope_approved", o)
        s = copy.deepcopy(SPEC); s["blocks"][0]["parts"].append({"label": "x", "kind": "extra system", "qty": 1})
        c, o, _ = self.go(s); self.assertEqual(c, 2)
        s = copy.deepcopy(SPEC); s["systems"] = ["a", "n8n", "b"]
        c, o, _ = self.go(s); self.assertEqual(c, 2); self.assertIn("middleware", o)

    def test_five_systems_charge_three_extras(self):
        s = copy.deepcopy(SPEC); s["systems"] = ["a", "b", "c", "d", "e"]
        c, o, out = self.go(s)
        rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
        self.assertEqual(rep["systems"], {"distinct_client_systems": 5, "extra_systems_charged": 3})
        self.assertEqual(rep["investment"], 2900 + 900)

    def test_migration_pieces_price_from_the_migration_rule(self):
        s = copy.deepcopy(SPEC); s["systems"] = ["a", "b"]
        s["blocks"] = [{"name": "Your Emails Moved", "desc": "x", "parts": [{"label": "57 automations moved", "kind": "migration_flow", "qty": 57},
                       {"label": "4 forms", "kind": "migration_form", "qty": 4}]},
                       {"name": "Your Pages Moved", "desc": "y", "parts": [{"label": "5 designs", "kind": "migration_page_layout", "qty": 5},
                       {"label": "20 pages", "kind": "migration_page", "qty": 20}, {"label": "4 calendars", "kind": "migration_calendar", "qty": 4}]}]
        c, o, out = self.go(s, rules(pricing_migrations=MIG))
        rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
        self.assertEqual(rep["investment"], 57 * 25 + 4 * 15 + 5 * 100 + 20 * 25 + 4 * 25, o)

    def test_migration_piece_without_the_migration_rule_is_refused(self):
        s = copy.deepcopy(SPEC); s["blocks"][0]["parts"].append({"label": "flows", "kind": "migration_flow", "qty": 3})
        c, o, out = self.go(s)
        self.assertEqual(c, 2); self.assertIn("pricing_migrations", o)

    def test_no_unsupported_terms_in_default_pdf(self):
        c, o, out = self.go(copy.deepcopy(SPEC))
        pdf = [os.path.join(out, f) for f in os.listdir(out) if f.endswith(".pdf")][0]
        txt = subprocess.run(["pdftotext", pdf, "-"], capture_output=True, text=True).stdout
        for bad in ("Chelsea", "6 Months to Speech", "net-15", "Standard Terms", "revision round", "10 business day", "7 business days", "is the signature", "Clause 01", "Who has handed me this before"):
            self.assertNotIn(bad, txt)
        self.assertIn("half to start and half on delivery", txt)
        self.assertIn("applicable Launch Forte client", " ".join(txt.split()))
        rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
        self.assertEqual(rep["unverified_defaults_and_flags"], [])

    def test_approved_testimonial_is_used(self):
        s = copy.deepcopy(SPEC)
        s["testimonial"] = {"quote": "Fictional test quote.", "name": "A Tester", "title": "Owner, Test Co", "source_ref": "test fixture"}
        c, o, out = self.go(s)
        pdf = [os.path.join(out, f) for f in os.listdir(out) if f.endswith(".pdf")][0]
        txt = subprocess.run(["pdftotext", pdf, "-"], capture_output=True, text=True).stdout
        self.assertIn("Fictional test quote.", txt)

    def test_support_days_cannot_change(self):
        s = copy.deepcopy(SPEC); s["fill"]["[SUPPORT DAYS]"] = "60"
        c, o, _ = self.go(s); self.assertEqual(c, 2); self.assertIn("30 days", o)

    def test_engagement_terms_input_is_refused(self):
        s = copy.deepcopy(SPEC); s["engagement_terms"] = {"net_days": 10, "standard_terms_attached": True, "source_ref": "x"}
        c, o, _ = self.go(s); self.assertEqual(c, 2); self.assertIn("engagement_terms", o)

    def test_unapproved_scope_is_a_draft_without_plan(self):
        s = copy.deepcopy(SPEC); s["buyer"]["scope_approved"] = False
        c, o, out = self.go(s); self.assertEqual(c, 3)
        rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
        self.assertFalse(rep["plan_offered"]); self.assertTrue(any("DRAFT" in x for x in rep["unverified_defaults_and_flags"]))

    # Card XHcOS9wu: owner approved adjustment. The gateway adds spec.adjustment from the adjusted ledger row.
    def adj(self, **over):
        a = {"adjusted_ledger_id": "LDG-bbbbbbbbbbbbbbbb", "original_ledger_id": "LDG-aaaaaaaaaaaaaaaa", "calculated_ledger_id": "LDG-aaaaaaaaaaaaaaaa", "calculated_cents": 350000,
             "adjustment_cents": -150000, "final_cents": 200000, "approval_ref": "account_thesis_event#13699", "honored_ref": "account_thesis_event#13672", "label": "Adjustment"}
        a.update(over); return a

    def test_adjusted_proposal_renders_final_price_with_one_adjustment_line_and_worksheet(self):
        s = copy.deepcopy(SPEC); s["adjustment"] = self.adj()
        c, o, out = self.go(s)
        self.assertIn(c, (0, 3), o)
        rep = json.load(open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("qa_report")][0]))
        self.assertEqual(rep["investment"], 2000); self.assertEqual(rep["milestones"], [1000, 1000])
        self.assertEqual(rep["adjustment"]["calculated_total"], 3500); self.assertEqual(rep["adjustment"]["final"], 2000)
        self.assertEqual(rep["price_problems"], []); self.assertEqual(rep["word_check"]["hard_hits"], [])
        ws = open([os.path.join(out, f) for f in os.listdir(out) if f.startswith("worksheet")][0]).read()
        for needle in ("LDG-aaaaaaaaaaaaaaaa", "LDG-bbbbbbbbbbbbbbbb", "account_thesis_event#13699", "CALCULATED TOTAL $3,500", "FINAL PRICE $2,000"):
            self.assertIn(needle, ws)
        txt = subprocess.run(["pdftotext", "-layout", os.path.join(out, rep["pdf"]), "-"], capture_output=True, text=True).stdout
        self.assertEqual(txt.count("Adjustment"), 1); self.assertNotIn("LDG-", txt); self.assertNotIn("account_thesis_event", txt)

    def test_adjustment_that_does_not_match_the_computed_scope_is_refused(self):
        s = copy.deepcopy(SPEC); s["adjustment"] = self.adj(calculated_cents=360000, final_cents=210000)
        c, o, out = self.go(s); self.assertEqual(c, 2); self.assertIn("computes", o)

    def test_adjustment_without_approval_event_is_refused(self):
        s = copy.deepcopy(SPEC); s["adjustment"] = self.adj(approval_ref="")
        c, o, out = self.go(s); self.assertEqual(c, 2); self.assertIn("approval event", o)

    def test_adjustment_that_raises_the_price_is_refused(self):
        s = copy.deepcopy(SPEC); s["adjustment"] = self.adj(adjustment_cents=50000, final_cents=400000)
        c, o, out = self.go(s); self.assertEqual(c, 2)


if __name__ == "__main__":
    unittest.main()
