// Gangio mail relay
//
// The official Stoat API image has its email text compiled in (plain
// "whitelabel" text for self-hosters). This tiny SMTP server sits between the
// API and Resend: it receives the API's plain email, works out which kind it is
// (verify / reset / deletion) from the link inside, renders the matching Gangio
// HTML template from /templates and sends it through the Resend API.
//
// Point Revolt.toml [api.smtp] at host "mail-relay", port 2525, use_tls = false.

const fs = require("node:fs");
const path = require("node:path");
const { SMTPServer } = require("smtp-server");
const { simpleParser } = require("mailparser");

const env = (k, d) => process.env[k] ?? d;
const RESEND_API_KEY = env("RESEND_API_KEY");
const FROM = env("MAIL_FROM", "Gangio <noreply@chromemt2.fun>");
const APP_URL = env("APP_URL", "https://gangio.chromemt2.fun").replace(/\/$/, "");
const LOGO_URL = env("LOGO_URL", `${APP_URL}/email-assets/gangio-logo.png`);
const RELAY_USER = env("RELAY_USER", "relay");
const RELAY_PASS = env("RELAY_PASS", process.env.MAIL_RELAY_PASS);
const TEMPLATES_DIR = env("TEMPLATES_DIR", "/templates");
const PORT = Number(env("PORT", "2525"));

if (!RESEND_API_KEY) throw new Error("RESEND_API_KEY is required");
if (!RELAY_PASS) throw new Error("RELAY_PASS is required");

const KINDS = {
  verify: {
    match: "/login/verify/",
    template: "verify_email.html",
    subject: "Verify your Gangio account",
    text: (url) =>
      `Welcome to Gangio!\n\nConfirm your email address by opening this link:\n${url}\n\nIf you didn't create a Gangio account, you can ignore this email.`,
  },
  reset: {
    match: "/login/reset/",
    template: "password_reset.html",
    subject: "Reset your Gangio password",
    text: (url) =>
      `A password reset was requested for your Gangio account.\n\nChoose a new password here:\n${url}\n\nIf you didn't request this, you can ignore this email.`,
  },
  deletion: {
    match: "/delete/",
    template: "account_deletion.html",
    subject: "Confirm your Gangio account deletion",
    text: (url) =>
      `You asked to delete your Gangio account.\n\nConfirm the deletion here:\n${url}\n\nIf you didn't request this, change your password right away.`,
  },
};

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function render(file, vars) {
  let html = fs.readFileSync(path.join(TEMPLATES_DIR, file), "utf8");
  for (const [k, v] of Object.entries(vars)) {
    html = html.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, "g"), escapeHtml(v));
  }
  return html;
}

function classify(text) {
  const urls = text.match(/https?:\/\/[^\s<>"']+/g) ?? [];
  for (const [kind, def] of Object.entries(KINDS)) {
    const url = urls.find((u) => u.includes(def.match));
    if (url) {
      // Stoat links deletion to /delete/<token>, but the web app's route is
      // /login/delete/<token>.
      const fixed = kind === "deletion" && !url.includes("/login/delete/")
        ? url.replace("/delete/", "/login/delete/")
        : url;
      return { kind, url: fixed };
    }
  }
  return null;
}

async function sendResend(payload) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Resend ${res.status}: ${body}`);
  return body;
}

async function handle(raw) {
  const mail = await simpleParser(raw);
  const to = (mail.to?.value ?? []).map((a) => a.address).filter(Boolean);
  if (!to.length) throw new Error("no recipient");
  const text = mail.text ?? "";
  const hit = classify(text);

  let payload;
  if (hit) {
    const def = KINDS[hit.kind];
    payload = {
      from: FROM,
      to,
      subject: def.subject,
      html: render(def.template, { url: hit.url, logo_url: LOGO_URL, app_url: APP_URL, email: to[0] }),
      text: def.text(hit.url),
    };
  } else {
    // Unknown email type: pass it through unchanged.
    payload = { from: FROM, to, subject: mail.subject ?? "Gangio", text, ...(mail.html ? { html: mail.html } : {}) };
  }
  const result = await sendResend(payload);
  console.log(`[mail-relay] sent ${hit?.kind ?? "passthrough"} -> ${to.join(",")} ${result}`);
}

const server = new SMTPServer({
  secure: false,
  allowInsecureAuth: true,
  authMethods: ["PLAIN", "LOGIN"],
  disabledCommands: ["STARTTLS"],
  size: 1024 * 1024,
  banner: "Gangio mail relay",
  onAuth(auth, _session, cb) {
    if (auth.username === RELAY_USER && auth.password === RELAY_PASS) return cb(null, { user: auth.username });
    cb(new Error("Invalid credentials"));
  },
  onData(stream, _session, cb) {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => {
      handle(Buffer.concat(chunks))
        .then(() => cb())
        .catch((err) => {
          console.error("[mail-relay] failed:", err.message);
          const e = new Error("Delivery failed");
          e.responseCode = 451;
          cb(e);
        });
    });
  },
});

server.on("error", (err) => console.error("[mail-relay] server error:", err.message));
server.listen(PORT, () => console.log(`[mail-relay] listening on ${PORT}, sending as ${FROM}`));
