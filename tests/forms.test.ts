import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classifyField, mapFields, matchOption, matchYearsOption, questionKey, readiness, summariseMapping, type FormField, type MappingInput } from "@/lib/forms/fields";
import { runForm, type FormRunInput, type FormRunPhase } from "@/lib/forms/runner";
import type { ProfileFacts } from "@/lib/resume/schema";

const facts: ProfileFacts = {
  fullName: "Sara Khan",
  firstName: "Sara",
  lastName: "Khan",
  email: "sara.khan@example.test",
  phone: "+971 50 123 4567",
  location: "Dubai, United Arab Emirates",
  linkedin: "https://linkedin.com/in/sarakhan",
  github: null,
  portfolio: null,
  headline: "Full-Stack Developer",
  summary: null,
  yearsOfExperience: 4,
  currentCompany: "Northwind Labs",
  currentTitle: "Software Engineer",
  workAuthorization: null,
  noticePeriod: null,
  skills: ["React", "TypeScript"],
  educationSummary: "BSc, Computer Science, University of Sharjah",
};

const input = (o: Partial<MappingInput> = {}): MappingInput => ({ facts, answers: [], coverLetter: null, hasResume: true, ...o });
const f = (label: string, o: Partial<FormField> = {}): FormField => ({ id: label, label, type: "text", required: true, ...o });
const yesNo = [
  { value: "y", label: "Yes" },
  { value: "n", label: "No" },
];

describe("field mapping", () => {
  it("recognises common application fields", () => {
    const cases: [string, string][] = [
      ["First Name *", "first_name"],
      ["Surname", "last_name"],
      ["Full name", "full_name"],
      ["Email address", "email"],
      ["Mobile number", "phone"],
      ["LinkedIn Profile", "linkedin"],
      ["Current employer", "current_company"],
      ["Job title", "current_title"],
      ["How many years of experience do you have?", "years_experience"],
      ["Are you legally authorized to work in the United States?", "work_authorization"],
      ["Will you now or in the future require visa sponsorship?", "sponsorship"],
      ["Salary expectations", "salary"],
      ["Notice period", "notice_period"],
      ["Are you willing to relocate?", "relocation"],
      ["Gender", "demographic"],
      ["Veteran status", "demographic"],
      ["Have you ever been convicted of a felony?", "legal_declaration"],
      ["I agree to the privacy policy", "consent"],
      ["Cover letter", "cover_letter"],
      ["How did you hear about us?", "referral_source"],
      ["What excites you about this role?", "custom"],
    ];
    for (const [label, kind] of cases) expect(classifyField(f(label)), label).toBe(kind);
    expect(classifyField(f("", { type: "file", name: "resume" }))).toBe("resume");
    expect(classifyField(f("Attach", { type: "file" }), 0)).toBe("resume");
    expect(classifyField(f("Transcript", { type: "file" }), 1)).toBe("additional_document");
    // A yes/no question that merely mentions a profile fact is not a request for that fact.
    expect(classifyField(f("Are you currently employed by your current company under a contract?"))).toBe("custom");
    expect(classifyField(f("Do you have a university degree?"))).toBe("custom");
    expect(classifyField(f("What is your current country of residence?"))).toBe("country");
    expect(classifyField(f("Have you previously worked at Acme?"))).toBe("legal_declaration");
    expect(classifyField(f("Video Link URL"))).toBe("custom");
  });

  it("fills contact details from the verified profile", () => {
    const mapped = mapFields([f("First name"), f("Last name"), f("Email", { type: "email" }), f("Phone", { type: "tel" }), f("LinkedIn", { type: "url" }), f("Resume", { type: "file" })], input());
    expect(mapped.map((m) => [m.kind, m.status, m.value ?? null])).toEqual([
      ["first_name", "filled", "Sara"],
      ["last_name", "filled", "Khan"],
      ["email", "filled", "sara.khan@example.test"],
      ["phone", "filled", "+971 50 123 4567"],
      ["linkedin", "filled", "https://linkedin.com/in/sarakhan"],
      ["resume", "filled", null],
    ]);
    expect(mapped.every((m) => m.source === "profile" || m.source === "resume")).toBe(true);
    expect(readiness(mapped).ready).toBe(true);
  });

  it("reports missing profile data instead of making it up", () => {
    const mapped = mapFields([f("GitHub URL"), f("Portfolio", { required: false }), f("Resume", { type: "file" })], input({ hasResume: false }));
    expect(mapped[0]).toMatchObject({ kind: "github", status: "missing" });
    expect(mapped[1]).toMatchObject({ status: "skipped" });
    expect(mapped[2]).toMatchObject({ kind: "resume", status: "missing" });
    expect(readiness(mapped).blocking).toHaveLength(2);
  });

  it("never answers legal, authorization, salary or demographic questions on its own", () => {
    const questions = [
      f("Are you legally authorized to work in the UAE?", { type: "radio", options: yesNo }),
      f("Will you require visa sponsorship?", { type: "select", options: yesNo }),
      f("Salary expectations"),
      f("Have you ever been convicted of a crime?", { type: "radio", options: yesNo }),
      f("I agree to the privacy policy", { type: "checkbox", options: [{ value: "c", label: "I agree" }] }),
      f("Gender", { type: "select", options: [{ value: "m", label: "Male" }, { value: "f", label: "Female" }, { value: "x", label: "Decline to self-identify" }] }),
      f("Notice period"),
    ];
    const mapped = mapFields(questions, input());
    expect(mapped.every((m) => m.status === "needs_user" && m.sensitive)).toBe(true);
    expect(mapped.every((m) => m.value === undefined)).toBe(true);
    expect(readiness(mapped).ready).toBe(false);

    // The same questions when optional are simply left blank.
    const optional = mapFields(questions.map((q) => ({ ...q, required: false })), input());
    expect(optional.every((m) => m.status === "skipped")).toBe(true);
  });

  it("does not turn the user's location into a work-authorization answer", () => {
    const withAuth = input({ facts: { ...facts, workAuthorization: "UAE resident" } });
    const [m] = mapFields([f("Are you authorized to work in the UAE?", { type: "radio", options: yesNo })], withAuth);
    expect(m.status).toBe("needs_user");
  });

  it("uses an approved answer only for the exact question it was given for", () => {
    const uae = "Are you legally authorized to work in the UAE?";
    const us = "Are you legally authorized to work in the United States?";
    const answers = [{ questionKey: questionKey(uae), answer: "Yes" }];
    const mapped = mapFields(
      [f(uae, { type: "radio", options: yesNo }), f(us, { type: "radio", options: yesNo })],
      input({ answers }),
    );
    expect(mapped[0]).toMatchObject({ status: "filled", value: "y", source: "approved_answer" });
    expect(mapped[1]).toMatchObject({ status: "needs_user" });
  });

  it("applies general approved answers such as salary to any wording", () => {
    const answers = [
      { questionKey: "salary", answer: "AED 22,000 per month" },
      { questionKey: "notice_period", answer: "30 days" },
      { questionKey: questionKey("What excites you about this role?"), answer: "The automation focus." },
    ];
    const mapped = mapFields([f("Expected salary"), f("What is your notice period?"), f("What excites you about this role?", { type: "textarea" })], input({ answers }));
    expect(mapped.map((m) => m.value)).toEqual(["AED 22,000 per month", "30 days", "The automation focus."]);
    // Sensitive values are not copied into run history.
    expect(summariseMapping(mapped)[0].value).toBe("(your approved answer)");
    expect(summariseMapping(mapped)[2].value).toBe("The automation focus.");
  });

  it("only picks an option that clearly matches", () => {
    expect(matchOption(yesNo, "Yes")?.value).toBe("y");
    expect(matchOption(yesNo, "no, I do not")?.value).toBe("n");
    expect(matchOption([{ value: "1", label: "Yes, I am authorized" }, { value: "2", label: "Yes, with sponsorship" }], "Yes")).toBeNull();
    expect(matchOption(yesNo, "Maybe")).toBeNull();
    const ranges = [{ value: "a", label: "0-2 years" }, { value: "b", label: "3-5 years" }, { value: "c", label: "6+ years" }];
    expect(matchYearsOption(ranges, 4)?.value).toBe("b");
    expect(matchYearsOption(ranges, 9)?.value).toBe("c");
    const [m] = mapFields([f("Years of experience", { type: "select", options: ranges })], input());
    expect(m).toMatchObject({ status: "filled", value: "b", display: "3-5 years" });
    const [bad] = mapFields([f("Salary expectations", { type: "select", options: yesNo })], input({ answers: [{ questionKey: "salary", answer: "AED 20k" }] }));
    expect(bad.status).toBe("needs_user");
    expect(bad.reason).toMatch(/does not match any of the available options/);
  });

  it("handles cover letters, extra documents and unexpected required questions", () => {
    const fields = [f("Cover letter", { type: "textarea" }), f("Portfolio samples", { type: "file" }), f("Describe a hard bug you fixed", { type: "textarea" })];
    const none = mapFields(fields, input());
    expect(none.map((m) => m.status)).toEqual(["missing", "needs_user", "needs_user"]);
    const withLetter = mapFields(fields, input({ coverLetter: "Dear Hiring Team..." }));
    expect(withLetter[0]).toMatchObject({ status: "filled", source: "cover_letter" });
  });
});

// ---------------------------------------------------------------------------
// Browser runs against local fixture pages. Nothing here touches a real site.
// ---------------------------------------------------------------------------
const page = (body: string) => `<!doctype html><html><head><title>Apply</title></head><body>${body}</body></html>`;

const SIMPLE = page(`
  <h1>Backend Engineer at Acme</h1>
  <form method="post" action="/simple/submit" enctype="multipart/form-data">
    <label for="fn">First Name *</label><input id="fn" name="first_name" required>
    <label for="ln">Last Name *</label><input id="ln" name="last_name" required>
    <label for="em">Email *</label><input id="em" name="email" type="email" required>
    <label for="ph">Phone</label><input id="ph" name="phone" type="tel">
    <label for="cv">Resume/CV *</label><input id="cv" name="resume" type="file" required>
    <label for="yx">Years of experience *</label>
    <select id="yx" name="years" required><option value="">Select</option><option value="0-2">0-2 years</option><option value="3-5">3-5 years</option><option value="6+">6+ years</option></select>
    <label for="gh">GitHub</label><input id="gh" name="github">
    <button type="submit">Submit Application</button>
  </form>`);

const MULTI = page(`
  <form id="app" onsubmit="event.preventDefault(); document.body.innerHTML = '<h1>Thank you for applying!</h1>';">
    <div id="s1">
      <label>Full name <input name="name" required></label>
      <label>Email <input name="email" type="email" required></label>
      <button type="button" onclick="document.getElementById('s1').style.display='none';document.getElementById('s2').style.display='block';">Next</button>
    </div>
    <div id="s2" style="display:none">
      <label>Phone <input name="phone" type="tel" required></label>
      <label>Resume <input name="resume" type="file" required></label>
      <button type="submit">Submit</button>
    </div>
  </form>`);

const SENSITIVE = page(`
  <form method="post" action="/simple/submit">
    <label>First name <input name="first_name" required></label>
    <fieldset><legend>Are you legally authorized to work in the UAE? *</legend>
      <label><input type="radio" name="auth" value="yes" required> Yes</label>
      <label><input type="radio" name="auth" value="no"> No</label>
    </fieldset>
    <label>Salary expectations * <input name="salary" required></label>
    <button type="submit">Submit application</button>
  </form>`);

const CAPTCHA = page(`
  <form method="post" action="/simple/submit"><label>First name <input name="first_name" required></label>
  <iframe src="/recaptcha/api2/anchor" width="300" height="80" title="reCAPTCHA"></iframe>
  <button type="submit">Submit</button></form>`);

const INVISIBLE = page(`
  <form method="post" action="/simple/submit"><label>First name <input name="first_name" required></label>
  <div class="grecaptcha-badge" style="visibility:hidden"></div><button type="submit">Submit</button></form>`);

const SILENT = page(`<form method="post" action="/silent/submit"><label>First name <input name="first_name" required></label><button type="submit">Submit</button></form>`);

const INVALID = page(`
  <form onsubmit="event.preventDefault(); document.getElementById('err').style.display='block';">
    <label>Email <input name="email" required></label>
    <div id="err" role="alert" style="display:none">Please use your work email address.</div>
    <button type="submit">Submit</button>
  </form>`);

// Markup patterns taken from real application systems: a custom dropdown with a
// hidden validation twin, option groups whose question sits in a sibling div,
// and a <select> nested inside its own <label>.
const REALISTIC = page(`
  <form method="post" action="/simple/submit">
    <label for="fn">First Name*</label><input id="fn" name="first_name" required>
    <div class="field">
      <label id="q1-label" for="q1">Are you subject to any employment agreements with your current employer?</label>
      <input id="q1" role="combobox" aria-labelledby="q1-label" aria-autocomplete="list">
      <input name="q1" required aria-hidden="true" tabindex="-1" style="opacity:0;position:absolute;width:1px;height:1px">
    </div>
    <li class="application-question">
      <div class="application-label">Pronouns</div>
      <ul><li><label><input type="checkbox" name="pronouns" value="he"> He/him</label></li><li><label><input type="checkbox" name="pronouns" value="she"> She/her</label></li></ul>
    </li>
    <li class="application-question">
      <div class="application-label">Age range</div>
      <ul><li><label><input type="radio" name="age" value="a"> 17 or younger</label></li><li><label><input type="radio" name="age" value="b"> 18-29</label></li></ul>
    </li>
    <label>Gender <select name="gender"><option value="">Select ...</option><option value="m">Male</option><option value="f">Female</option></select></label>
    <label for="vid">Video Link URL</label><input id="vid" name="video">
    <label for="co">Current company ✱</label><input id="co" name="org" required>
    <button type="submit">Submit application</button>
  </form>`);

const routes: Record<string, string> = {
  "/realistic": REALISTIC,
  "/simple": SIMPLE,
  "/multi": MULTI,
  "/sensitive": SENSITIVE,
  "/captcha": CAPTCHA,
  "/invisible": INVISIBLE,
  "/silent": SILENT,
  "/invalid": INVALID,
  "/closed": page("<h1>Backend Engineer</h1><p>This position has been filled and we are no longer accepting applications.</p>"),
  "/login": page('<h1>Sign in to apply</h1><form><input type="email" name="u"><input type="password" name="p"><button>Sign in</button></form>'),
  "/recaptcha/api2/anchor": "<html><body>I'm not a robot</body></html>",
};

let server: Server;
let browser: Browser;
let base: string;
let resumePath: string;
const submissions: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        submissions.push(`${url}\n${Buffer.concat(chunks).toString("latin1")}`);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          url.startsWith("/silent")
            ? page("<h1>Careers</h1><p>Browse our open roles.</p>")
            : page("<h1>Thank you for applying.</h1><p>We have received your application. Application ID: APP-48213</p>"),
        );
      });
      return;
    }
    const html = routes[url];
    res.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    res.end(html ?? page("<h1>Not found</h1>"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ headless: true });
  resumePath = path.join(mkdtempSync(path.join(tmpdir(), "job-agent-test-")), "Sara-Khan-CV.pdf");
  writeFileSync(resumePath, "%PDF-1.4 test resume");
});

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const run = (route: string, o: Partial<FormRunInput> = {}, phases: FormRunPhase[] = []) =>
  runForm(
    { url: `${base}${route}`, mode: "submit", resumePath, strictCaptcha: false, allowPrivateHosts: true, ...input(), ...o },
    {
      browser,
      settleMs: 150,
      verifyTimeoutMs: 2500,
      onPhase: async (p) => {
        phases.push(p);
      },
    },
  );

describe("form automation", () => {
  it("fills, uploads, submits and verifies the confirmation page", async () => {
    submissions.length = 0;
    const phases: FormRunPhase[] = [];
    const result = await run("/simple", {}, phases);
    expect(result.status).toBe("submitted");
    expect(result.evidence.confirmationText).toMatch(/received your application/);
    expect(result.evidence.reference).toBe("APP-48213");
    expect(result.screenshot?.length).toBeGreaterThan(1000);
    expect(phases).toEqual(["started", "filling", "submit_clicked", "verifying", "done"]);

    expect(submissions).toHaveLength(1);
    const body = submissions[0];
    expect(body).toMatch(/name="first_name"\r\n\r\nSara/);
    expect(body).toMatch(/name="last_name"\r\n\r\nKhan/);
    expect(body).toMatch(/name="email"\r\n\r\nsara\.khan@example\.test/);
    expect(body).toMatch(/name="years"\r\n\r\n3-5/);
    expect(body).toMatch(/name="resume"; filename="Sara-Khan-CV\.pdf"/);
    expect(body).toContain("%PDF-1.4 test resume");
    // Optional field with no verified value stays empty.
    expect(body).toMatch(/name="github"\r\n\r\n\r\n/);
  });

  it("checks a form without submitting it in preflight mode", async () => {
    submissions.length = 0;
    const result = await run("/simple", { mode: "preflight" });
    expect(result.status).toBe("preflight_ready");
    expect(result.submitClicked).toBe(false);
    expect(submissions).toHaveLength(0);
    expect(result.mapping.find((m) => m.kind === "resume")?.status).toBe("filled");
    expect(result.mapping.find((m) => m.kind === "github")?.status).toBe("skipped");
  });

  it("reads real-world form markup correctly", async () => {
    submissions.length = 0;
    const result = await run("/realistic", { mode: "preflight" });
    const fields = result.mapping.map((m) => ({ label: m.label, kind: m.kind, required: m.required, type: m.type }));
    expect(fields).toEqual([
      { label: "First Name*", kind: "first_name", required: true, type: "text" },
      // One field, not two, and required because its hidden twin is.
      { label: "Are you subject to any employment agreements with your current employer?", kind: "legal_declaration", required: true, type: "combobox" },
      { label: "Pronouns", kind: "demographic", required: false, type: "checkbox" },
      { label: "Age range", kind: "demographic", required: false, type: "radio" },
      // The label does not swallow the option text.
      { label: "Gender", kind: "demographic", required: false, type: "select" },
      { label: "Video Link URL", kind: "custom", required: false, type: "text" },
      { label: "Current company ✱", kind: "current_company", required: true, type: "text" },
    ]);
    // The legal question blocks; it is never answered with the employer's name.
    expect(result.status).toBe("preflight_blocked");
    expect(result.missing.map((m) => m.kind)).toEqual(["legal_declaration"]);
    expect(submissions).toHaveLength(0);
  });

  it("works through a multi-step form", async () => {
    const result = await run("/multi");
    expect(result.status).toBe("submitted");
    expect(result.steps).toBe(2);
    expect(result.mapping.map((m) => m.kind)).toEqual(["full_name", "email", "phone", "resume"]);
  });

  it("stops before submitting when a required question has no verified answer", async () => {
    submissions.length = 0;
    const phases: FormRunPhase[] = [];
    const result = await run("/sensitive", {}, phases);
    expect(result.status).toBe("needs_attention");
    expect(result.submitClicked).toBe(false);
    expect(result.missing.map((m) => m.kind).sort()).toEqual(["salary", "work_authorization"]);
    expect(result.missing.find((m) => m.kind === "work_authorization")?.options).toEqual(["Yes", "No"]);
    expect(result.blockers[0]).toMatch(/Nothing was submitted/);
    expect(phases).not.toContain("submit_clicked");
    expect(submissions).toHaveLength(0);
  });

  it("submits the same form once the user has approved the answers", async () => {
    submissions.length = 0;
    const result = await run("/sensitive", {
      answers: [
        { questionKey: questionKey("Are you legally authorized to work in the UAE? *"), answer: "Yes" },
        { questionKey: "salary", answer: "AED 22,000" },
      ],
    });
    expect(result.status).toBe("submitted");
    expect(submissions[0]).toContain("auth=yes");
    expect(submissions[0]).toContain("salary=AED+22%2C000");
  });

  it("does not attempt to get past a CAPTCHA", async () => {
    submissions.length = 0;
    const result = await run("/captcha");
    expect(result.status).toBe("needs_attention");
    expect(result.blockers[0]).toMatch(/CAPTCHA or bot check/);
    expect(result.submitClicked).toBe(false);
    expect(submissions).toHaveLength(0);
  });

  it("treats background bot checks as a blocker only in strict mode", async () => {
    const strict = await run("/invisible", { strictCaptcha: true });
    expect(strict.status).toBe("needs_attention");
    expect(strict.blockers[0]).toMatch(/strict mode/);
    const normal = await run("/invisible");
    expect(normal.status).toBe("submitted");
  });

  it("reports an unconfirmed result when the site never acknowledges the submission", async () => {
    const result = await run("/silent");
    expect(result.status).toBe("unconfirmed");
    expect(result.submitClicked).toBe(true);
    expect(result.evidence.confirmationText).toBeUndefined();
  });

  it("captures validation errors as a clean failure that can be retried", async () => {
    const result = await run("/invalid");
    expect(result.status).toBe("failed");
    expect(result.validationErrors).toEqual(["Please use your work email address."]);
    expect(result.submitClicked).toBe(false);
  });

  it("detects closed listings, login walls and missing pages", async () => {
    const closed = await run("/closed");
    expect(closed).toMatchObject({ status: "needs_attention", listingClosed: true });
    const login = await run("/login");
    expect(login.status).toBe("needs_attention");
    expect(login.blockers[0]).toMatch(/signing in/);
    const gone = await run("/does-not-exist");
    expect(gone).toMatchObject({ status: "needs_attention", listingClosed: true });
  });

  it("validates the application URL before opening anything", async () => {
    const local = await runForm({ url: "http://127.0.0.1:1/x", mode: "submit", resumePath, strictCaptcha: false, ...input() }, { browser });
    expect(local.status).toBe("needs_attention");
    expect(local.blockers[0]).toMatch(/not a valid, public web address/);
    const insecure = await runForm({ url: "http://example.com/apply", mode: "submit", resumePath, strictCaptcha: false, ...input() }, { browser });
    expect(insecure.blockers[0]).toMatch(/https/);
    const script = await runForm({ url: "javascript:alert(1)", mode: "submit", resumePath, strictCaptcha: false, ...input() }, { browser });
    expect(script.status).toBe("needs_attention");
  });

  it("respects robots.txt for the application page", async () => {
    submissions.length = 0;
    const result = await runForm(
      { url: `${base}/simple`, mode: "submit", resumePath, strictCaptcha: false, allowPrivateHosts: true, ...input() },
      { browser, robotsAllowed: async () => false },
    );
    expect(result.status).toBe("needs_attention");
    expect(result.blockers[0]).toMatch(/robots\.txt/);
    expect(submissions).toHaveLength(0);
  });
});
