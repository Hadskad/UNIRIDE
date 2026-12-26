const firebase = require("./firebase");
const { normalizeAuthContext } = require("./authz");

function extractBearerToken(headerValue) {
  if (!headerValue || typeof headerValue !== "string") {
    return null;
  }

  const token = headerValue.startsWith("Bearer ")
    ? headerValue.slice("Bearer ".length).trim()
    : headerValue.trim();

  return token.length > 0 ? token : null;
}

function createVerifyTokenMiddleware({ checkRevoked = false, firebaseAuth } = {}) {
  const auth = firebaseAuth ?? firebase.auth();

  return async function verifyToken(req, res, next) {
    const token = extractBearerToken(req.headers.authorization);
    if (token == null) {
      return res.status(401).json({ error: "Missing Authorization header." });
    }

    try {
      const decoded = await auth.verifyIdToken(token, checkRevoked);
      req.user = decoded;
      req.auth = normalizeAuthContext(decoded);
      if (
        req.auth.isInternalPhoneAlias === true &&
        req.auth.signInProvider !== "password"
      ) {
        return res.status(403).json({
          error: "Sign in with your phone number and password to continue.",
        });
      }
      return next();
    } catch (error) {
      if (error?.code === "auth/id-token-revoked" || error?.code === "auth/user-disabled") {
        return res.status(401).json({ error: "Authentication token is no longer valid." });
      }
      return res.status(401).json({ error: "Invalid token." });
    }
  };
}

const requireVerifiedToken = createVerifyTokenMiddleware();
const requireRevocationCheckedToken = createVerifyTokenMiddleware({
  checkRevoked: true,
});

module.exports = {
  extractBearerToken,
  createVerifyTokenMiddleware,
  requireVerifiedToken,
  requireRevocationCheckedToken,
};
