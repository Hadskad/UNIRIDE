const firebase = require("./firebase");

async function verifyToken(req, res, next) {
  const header = req.headers.authorization;
  if (!header || typeof header !== "string") {
    return res.status(401).json({ error: "Missing Authorization header." });
  }

  const token = header.startsWith("Bearer ")
    ? header.slice("Bearer ".length).trim()
    : header.trim();

  if (!token) {
    return res.status(401).json({ error: "Missing bearer token." });
  }

  try {
    const decoded = await firebase.auth().verifyIdToken(token);
    req.user = decoded;
    return next();
  } catch (_) {
    return res.status(401).json({ error: "Invalid token." });
  }
}

module.exports = verifyToken;

