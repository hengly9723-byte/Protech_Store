import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Load variables from a local .env file if present (without overriding existing process.env).
 */
function loadLocalEnv() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadLocalEnv();

const PORT = Number(process.env.PORT || 8788);
const BAKONG_BASE_URL = (
  process.env.BAKONG_BASE_URL || "https://api-bakong.nbc.gov.kh"
).replace(/\/+$/, "");
const BAKONG_TIMEOUT_MS = Number(process.env.BAKONG_TIMEOUT_MS || 15000);

function redactMd5(md5) {
  const s = String(md5 || "").trim();
  if (s.length <= 8) return "***";
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

async function handleCheckMd5(req, res) {
  const relaySecret = String(process.env.RELAY_SECRET || "").trim();
  const bakongToken = String(process.env.BAKONG_TOKEN || "").trim();

  if (!relaySecret || !bakongToken) {
    console.error("[bakong-relay] Missing RELAY_SECRET or BAKONG_TOKEN in environment.");
    return sendJson(res, 500, {
      error: "Relay server is not configured (missing RELAY_SECRET or BAKONG_TOKEN).",
    });
  }

  const incomingSecret = String(req.headers["x-relay-secret"] || "").trim();
  if (!incomingSecret || !timingSafeEqualStr(incomingSecret, relaySecret)) {
    return sendJson(res, 401, { error: "Unauthorized: invalid x-relay-secret." });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    const status = err.message === "BODY_TOO_LARGE" ? 413 : 400;
    return sendJson(res, status, { error: `Invalid request body: ${err.message}` });
  }

  const md5 = String(body?.md5 || "").trim().toLowerCase();
  if (!md5 || !/^[a-f0-9]{32}$/.test(md5)) {
    return sendJson(res, 400, { error: "Missing or invalid 32-char hex 'md5' field." });
  }

  const targetUrl = `${BAKONG_BASE_URL}/v1/check_transaction_by_md5`;
  try {
    const upstreamResp = await fetch(targetUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bakongToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "protech-store-bakong-relay/1.0 (+https://protech-store)",
      },
      body: JSON.stringify({ md5 }),
      signal: AbortSignal.timeout(BAKONG_TIMEOUT_MS),
    });

    const contentType = upstreamResp.headers.get("content-type") || "";
    const rawText = await upstreamResp.text();

    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    if (parsed !== null && typeof parsed === "object") {
      console.log(
        `[bakong-relay] md5=${redactMd5(md5)} status=${upstreamResp.status} responseCode=${parsed?.responseCode ?? "null"} errorCode=${parsed?.errorCode ?? "null"}`
      );
      return sendJson(res, upstreamResp.status, parsed);
    }

    console.warn(
      `[bakong-relay] Non-JSON upstream response md5=${redactMd5(md5)} status=${upstreamResp.status} contentType=${contentType}`
    );
    return sendJson(res, upstreamResp.status, {
      responseCode: null,
      errorCode: null,
      error: `Upstream Bakong returned non-JSON response (HTTP ${upstreamResp.status})`,
      upstream_status: upstreamResp.status,
      content_type: contentType,
      body_preview: rawText.slice(0, 300),
    });
  } catch (err) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    console.error(
      `[bakong-relay] Upstream error md5=${redactMd5(md5)} timeout=${isTimeout}: ${err?.message || err}`
    );
    return sendJson(res, isTimeout ? 504 : 502, {
      responseCode: null,
      errorCode: null,
      error: isTimeout
        ? `Bakong upstream request timed out after ${BAKONG_TIMEOUT_MS}ms`
        : `Bakong upstream request failed: ${err?.message || String(err)}`,
    });
  }
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "bakong-relay" });
  }

  if (req.method === "POST" && url.pathname === "/api/bakong/check-md5") {
    return handleCheckMd5(req, res);
  }

  return sendJson(res, 404, { error: "Not found" });
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => {
    console.log(`[bakong-relay] Listening on port ${PORT} -> ${BAKONG_BASE_URL}`);
  });
}
