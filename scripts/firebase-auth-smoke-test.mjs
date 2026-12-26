#!/usr/bin/env node

const CONFIG = {
  staging: {
    projectId: "uniride-staging",
    apiKey: "AIzaSyCtXM9T0iR96Ul11zpCqmthJOKnzyv2T-I",
    functionsRegion: "us-central1",
  },
  production: {
    projectId: "uniride-142c3",
    apiKey: "AIzaSyAMXgXq0qU1-RVh5y7KwDPj1QkIwhBNUoE",
    functionsRegion: "us-central1",
  },
};

function parseArgs(argv) {
  const args = {
    env: "staging",
    mode: "signup",
    role: "rider",
    name: "Smoke Test User",
    phone: "+2348012345678",
    plateNumber: "SMK-001",
    apiBase: "",
    keepUser: false,
  };

  for (let index = 2; index < argv.length; index += 1) {
    const raw = argv[index];
    if (raw === "--keep-user") {
      args.keepUser = true;
      continue;
    }

    if (!raw.startsWith("--")) {
      throw new Error(`Unexpected argument "${raw}".`);
    }

    const key = raw.slice(2);
    const value = argv[index + 1];
    if (value == null || value.startsWith("--")) {
      throw new Error(`Missing value for --${key}.`);
    }
    index += 1;

    switch (key) {
      case "env":
      case "mode":
      case "role":
      case "name":
      case "phone":
      case "plate-number":
      case "api-base":
      case "email":
      case "password":
        args[key.replaceAll("-", "")] = value;
        break;
      default:
        throw new Error(`Unknown argument --${key}.`);
    }
  }

  return args;
}

function requireConfig(env) {
  const config = CONFIG[env];
  if (config == null) {
    throw new Error(`Unsupported env "${env}". Expected staging or production.`);
  }
  return config;
}

function decodeJwtPayload(token) {
  const payload = token.split(".")[1];
  if (!payload) return {};
  const normalized = payload.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
}

async function postJson(url, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text.trim().length === 0 ? null : JSON.parse(text);
  } catch (_) {
    json = { raw: text };
  }
  return { response, json };
}

async function signUp({ apiKey, email, password }) {
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${apiKey}`;
  const { response, json } = await postJson(url, {
    email,
    password,
    returnSecureToken: true,
  });
  if (!response.ok) {
    throw new Error(`signUp failed (${response.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

async function signIn({ apiKey, email, password }) {
  const url =
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`;
  const { response, json } = await postJson(url, {
    email,
    password,
    returnSecureToken: true,
  });
  if (!response.ok) {
    throw new Error(`signIn failed (${response.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

async function deleteAuthUser({ apiKey, idToken }) {
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${apiKey}`;
  const { response, json } = await postJson(url, { idToken });
  if (!response.ok) {
    throw new Error(`Auth cleanup failed (${response.status}): ${JSON.stringify(json)}`);
  }
}

async function callCompleteUserProfile({ config, idToken, args }) {
  const url =
    `https://${config.functionsRegion}-${config.projectId}.cloudfunctions.net/completeUserProfile`;
  const payload = {
    data: {
      name: args.name,
      phone: args.phone,
      appRole: args.role,
      plateNumber: args.role === "rider" ? args.platenumber : null,
    },
  };

  const { response, json } = await postJson(url, payload, {
    authorization: `Bearer ${idToken}`,
  });
  return { url, response, json };
}

async function cleanupThroughApi({ apiBase, idToken }) {
  if (!apiBase) return false;
  const url = new URL("/account/delete", apiBase).toString();
  const { response, json } = await postJson(url, {}, {
    authorization: `Bearer ${idToken}`,
  });
  if (!response.ok) {
    throw new Error(`API cleanup failed (${response.status}): ${JSON.stringify(json)}`);
  }
  return true;
}

async function main() {
  const args = parseArgs(process.argv);
  const config = requireConfig(args.env);
  const email =
    args.email ??
    `uniride.smoke.${Date.now()}@example.com`;
  const password =
    args.password ??
    `Smoke-${Date.now()}-Passw0rd!`;

  if (!["signup", "signin"].includes(args.mode)) {
    throw new Error('Unsupported --mode. Expected "signup" or "signin".');
  }
  if (!["student", "rider"].includes(args.role)) {
    throw new Error('Unsupported --role. Expected "student" or "rider".');
  }

  console.log(`env=${args.env}`);
  console.log(`firebaseProject=${config.projectId}`);
  console.log(`mode=${args.mode}`);
  console.log(`email=${email}`);

  const authResult = args.mode === "signup"
    ? await signUp({ apiKey: config.apiKey, email, password })
    : await signIn({ apiKey: config.apiKey, email, password });

  const idToken = authResult.idToken;
  const decoded = decodeJwtPayload(idToken);
  console.log(`uid=${authResult.localId}`);
  console.log(`tokenAud=${decoded.aud ?? ""}`);
  console.log(`tokenIssuer=${decoded.iss ?? ""}`);

  const callable = await callCompleteUserProfile({
    config,
    idToken,
    args,
  });
  console.log(`callableUrl=${callable.url}`);
  console.log(`callableStatus=${callable.response.status}`);
  console.log(`callableBody=${JSON.stringify(callable.json)}`);

  if (!callable.response.ok) {
    throw new Error("completeUserProfile callable failed.");
  }

  if (args.keepUser) {
    console.log("cleanup=skipped");
    return;
  }

  try {
    const cleanedThroughApi = await cleanupThroughApi({
      apiBase: args.apibase,
      idToken,
    });
    if (cleanedThroughApi) {
      console.log("cleanup=api account/delete");
      return;
    }
  } catch (error) {
    console.log(`cleanupApiWarning=${error.message}`);
  }

  await deleteAuthUser({ apiKey: config.apiKey, idToken });
  console.log("cleanup=firebase auth delete only");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
