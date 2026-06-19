export class AuthError extends Error {
  constructor(
    readonly code: "AUTH_INVALID" | "AUTH_EXPIRED" | "AUTH_CONFIG_MISSING",
    message: string
  ) {
    super(message);
    this.name = "AuthError";
  }
}
