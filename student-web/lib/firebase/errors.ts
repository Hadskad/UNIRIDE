export function friendlyFirebaseError(error: unknown) {
  const message =
    typeof error === "object" && error != null && "message" in error
      ? String(error.message)
      : "";

  if (message.includes("auth/popup-closed-by-user")) {
    return "The Google sign-in window was closed before completion.";
  }
  if (message.includes("auth/invalid-credential")) {
    return "That email and password combination is not valid.";
  }
  if (message.includes("auth/user-not-found")) {
    return "No account exists for that email address.";
  }
  if (message.includes("auth/wrong-password")) {
    return "The password is incorrect.";
  }
  if (message.includes("auth/email-already-in-use")) {
    return "That email address is already in use.";
  }
  if (message.includes("auth/weak-password")) {
    return "Use a stronger password with at least 6 characters.";
  }
  if (message.includes("auth/network-request-failed")) {
    return "The network request failed. Check your connection and try again.";
  }

  return message || "Something went wrong. Please try again.";
}
