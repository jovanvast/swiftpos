// server/lib/payments-providers.js — ported from main.cjs's mobile-money
// payment IPC handlers (get/set-payment-config, payments-request-to-pay,
// payments-check-status) and their MTN/Airtel helper functions, essentially
// byte-for-byte — only the config storage location changed (a server-side
// data dir instead of Electron's userData), and IPC replies became plain
// return values for Express routes to shape into JSON.
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function paymentConfigPath() {
  return process.env.SWIFTPOS_PAYMENTS_CONFIG_PATH || path.join(__dirname, "..", "data", "payments-config.json");
}

export function readPaymentConfig() {
  try { return JSON.parse(fs.readFileSync(paymentConfigPath(), "utf8")); } catch { return {}; }
}

export function writePaymentConfig(cfg) {
  fs.mkdirSync(path.dirname(paymentConfigPath()), { recursive: true });
  fs.writeFileSync(paymentConfigPath(), JSON.stringify(cfg), "utf8");
}

export function getPaymentConfigStatus() {
  const cfg = readPaymentConfig();
  return {
    mtn:               Boolean(cfg.mtn?.subscriptionKey && cfg.mtn?.apiUser && cfg.mtn?.apiKey),
    mtnEnvironment:    cfg.mtn?.environment || "sandbox",
    airtel:            Boolean(cfg.airtel?.clientId && cfg.airtel?.clientSecret),
    airtelEnvironment: cfg.airtel?.environment || "sandbox",
  };
}

// fields: { environment, subscriptionKey, apiUser, apiKey } for mtn,
//         { environment, clientId, clientSecret } for airtel.
// Blank fields are left unchanged (write-only editing — never round-trips a
// saved secret back into the caller).
export function setPaymentConfig(provider, fields) {
  if (provider !== "mtn" && provider !== "airtel") throw new Error("Unknown provider");
  const cfg = readPaymentConfig();
  const existing = cfg[provider] || {};
  const merged = { ...existing };
  for (const [k, v] of Object.entries(fields || {})) {
    if (v !== "" && v != null) merged[k] = v;
  }
  cfg[provider] = merged;
  writePaymentConfig(cfg);
  return true;
}

const MTN_BASE_URL    = { sandbox: "https://sandbox.momodeveloper.mtn.com", production: "https://proxy.momoapi.mtn.com" };
const AIRTEL_BASE_URL = { sandbox: "https://openapiuat.airtel.africa",      production: "https://openapi.airtel.africa" };

async function mtnGetToken(cfg) {
  const base = MTN_BASE_URL[cfg.environment] || MTN_BASE_URL.sandbox;
  const basic = Buffer.from(`${cfg.apiUser}:${cfg.apiKey}`).toString("base64");
  const res = await fetch(`${base}/collection/token/`, {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": cfg.subscriptionKey, "Authorization": `Basic ${basic}` },
  });
  if (!res.ok) throw new Error(`MTN auth failed (${res.status})`);
  const json = await res.json();
  return json.access_token;
}

// NOTE: field names/paths follow MTN's publicly documented Collection API
// (Request to Pay) shape as of this writing. Verify against the current
// MTN MoMo Developer Portal docs once real sandbox credentials are in hand —
// this is the one function to adjust if the real response shape differs.
async function mtnRequestToPay(cfg, phone, amount, externalId) {
  const base = MTN_BASE_URL[cfg.environment] || MTN_BASE_URL.sandbox;
  const token = await mtnGetToken(cfg);
  const referenceId = crypto.randomUUID();
  const res = await fetch(`${base}/collection/v1_0/requesttopay`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "X-Reference-Id": referenceId,
      "X-Target-Environment": cfg.environment === "production" ? (cfg.targetEnvironment || "mtnuganda") : "sandbox",
      "Ocp-Apim-Subscription-Key": cfg.subscriptionKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: String(amount),
      currency: "UGX",
      externalId,
      payer: { partyIdType: "MSISDN", partyId: phone },
      payerMessage: "Payment",
      payeeNote: "Payment",
    }),
  });
  if (!res.ok && res.status !== 202) throw new Error(`MTN request-to-pay failed (${res.status})`);
  return referenceId;
}

async function mtnCheckStatus(cfg, referenceId) {
  const base = MTN_BASE_URL[cfg.environment] || MTN_BASE_URL.sandbox;
  const token = await mtnGetToken(cfg);
  const res = await fetch(`${base}/collection/v1_0/requesttopay/${referenceId}`, {
    headers: {
      "Authorization": `Bearer ${token}`,
      "X-Target-Environment": cfg.environment === "production" ? (cfg.targetEnvironment || "mtnuganda") : "sandbox",
      "Ocp-Apim-Subscription-Key": cfg.subscriptionKey,
    },
  });
  if (!res.ok) throw new Error(`MTN status check failed (${res.status})`);
  const json = await res.json();
  return { status: json.status, raw: json };
}

async function airtelGetToken(cfg) {
  const base = AIRTEL_BASE_URL[cfg.environment] || AIRTEL_BASE_URL.sandbox;
  const res = await fetch(`${base}/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: "client_credentials" }),
  });
  if (!res.ok) throw new Error(`Airtel auth failed (${res.status})`);
  const json = await res.json();
  return json.access_token;
}

// NOTE: same caveat as mtnRequestToPay — this follows Airtel Money's publicly
// documented Collections/Merchant Payment API shape. Verify against the
// current Airtel Money developer portal docs once real credentials exist.
async function airtelRequestToPay(cfg, phone, amount, externalId) {
  const base = AIRTEL_BASE_URL[cfg.environment] || AIRTEL_BASE_URL.sandbox;
  const token = await airtelGetToken(cfg);
  const localMsisdn = phone.startsWith("256") ? phone.slice(3) : phone;
  const res = await fetch(`${base}/merchant/v1/payments/`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Country": "UG",
      "X-Currency": "UGX",
    },
    body: JSON.stringify({
      reference: externalId,
      subscriber: { country: "UG", currency: "UGX", msisdn: localMsisdn },
      transaction: { amount, country: "UG", currency: "UGX", id: externalId },
    }),
  });
  if (!res.ok) throw new Error(`Airtel request-to-pay failed (${res.status})`);
  return externalId;
}

async function airtelCheckStatus(cfg, referenceId) {
  const base = AIRTEL_BASE_URL[cfg.environment] || AIRTEL_BASE_URL.sandbox;
  const token = await airtelGetToken(cfg);
  const res = await fetch(`${base}/standard/v1/payments/${referenceId}`, {
    headers: { "Authorization": `Bearer ${token}`, "X-Country": "UG", "X-Currency": "UGX" },
  });
  if (!res.ok) throw new Error(`Airtel status check failed (${res.status})`);
  const json = await res.json();
  const raw = json.data?.transaction?.status || "";
  const status = raw === "TA" ? "SUCCESSFUL" : raw === "TF" ? "FAILED" : "PENDING";
  return { status, raw: json };
}

export async function requestToPay(provider, phone, amount, externalId) {
  const cfg = readPaymentConfig()[provider];
  if (!cfg) return { ok: false, error: "Not configured. Add credentials in Settings → Payment integrations." };
  try {
    const referenceId = provider === "mtn"
      ? await mtnRequestToPay(cfg, phone, amount, externalId)
      : await airtelRequestToPay(cfg, phone, amount, externalId);
    return { ok: true, referenceId };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function checkPaymentStatus(provider, referenceId) {
  const cfg = readPaymentConfig()[provider];
  if (!cfg) return { ok: false, error: "Not configured." };
  try {
    const result = provider === "mtn"
      ? await mtnCheckStatus(cfg, referenceId)
      : await airtelCheckStatus(cfg, referenceId);
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
