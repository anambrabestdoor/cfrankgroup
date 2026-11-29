import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { db } from "./db";
import { NextRequest } from "next/server";

// Security: JWT_SECRET MUST be configured as an environment variable.
if (!process.env.JWT_SECRET && process.env.NODE_ENV === "production") {
  throw new Error("[SECURITY] JWT_SECRET environment variable is not set. Refusing to start.");
}
const JWT_SECRET_STRING = process.env.JWT_SECRET || "cfrank-local-dev-only-not-for-production";
const SECRET_KEY = new TextEncoder().encode(JWT_SECRET_STRING);

export const ADMIN_COOKIE_NAME = "cfg_admin_token";

export interface AdminSession {
  email: string;
  role: "admin" | "editor";
  name?: string;
  isSuperAdmin?: boolean;
  /** businessId restricts this admin to managing only products/orders for one division */
  businessId?: string;
}

export interface AdminValidationResult {
  valid: boolean;
  email: string;
  role: "admin" | "editor";
  name?: string;
  isSuperAdmin: boolean;
  businessId?: string;
}

/**
 * Signs a cryptographic JWT session token for the administrator or editor.
 */
export async function signAdminToken(
  email: string,
  role: "admin" | "editor" = "admin",
  rememberMe = false
): Promise<string> {
  const expiration = rememberMe ? "30d" : "8h";

  return await new SignJWT({ email, role })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(expiration)
    .sign(SECRET_KEY);
}

/**
 * Verifies an admin or editor JWT token. Returns session payload if valid, null otherwise.
 */
export async function verifyAdminToken(token: string): Promise<AdminSession | null> {
  try {
    const { payload } = await jwtVerify(token, SECRET_KEY);
    if (
      payload &&
      (payload.role === "admin" || payload.role === "editor") &&
      typeof payload.email === "string"
    ) {
      return {
        email: payload.email,
        role: payload.role as "admin" | "editor",
        name: typeof payload.name === "string" ? payload.name : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validates request cookies and headers for an authenticated admin or editor.
 */
export async function verifyAdminRequest(req: NextRequest): Promise<AdminSession | null> {
  const token =
    req.cookies.get(ADMIN_COOKIE_NAME)?.value ||
    req.cookies.get("token")?.value ||
    req.cookies.get("abd_admin_token")?.value ||
    req.headers.get("authorization")?.replace("Bearer ", "");

  if (!token) return null;

  const adminSession = await verifyAdminToken(token);
  if (adminSession) return adminSession;

  try {
    const dbPayload = db.verifyToken(token);
    if (dbPayload && (dbPayload.role === "admin" || dbPayload.role === "editor")) {
      return {
        email: dbPayload.email,
        role: dbPayload.role,
        name: dbPayload.name,
      };
    }
  } catch {}

  return null;
}

/**
 * Validates server-side admin or editor credentials.
 * 1. Checks primary environment variables (Super Administrator).
 * 2. Checks secondary editors and administrators registered in the database.
 */
export async function validateAdminCredentials(
  email: string,
  password: string
): Promise<AdminValidationResult> {
  const cleanEmail = email.trim().toLowerCase();

  // 1. Primary Super Administrator (env vars)
  const configuredEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const configuredPassword = process.env.ADMIN_PASSWORD;

  if (configuredEmail && configuredPassword && cleanEmail === configuredEmail && password === configuredPassword) {
    return {
      valid: true,
      email: configuredEmail,
      role: "admin",
      name: "Super Administrator",
      isSuperAdmin: true,
    };
  }

  // 2. Database Editors and Secondary Administrators
  try {
    const user = await db.getUserByEmail(cleanEmail);
    if (user && (user.role === "admin" || (user as any).role === "editor") && user.passwordHash) {
      const isMatch = await bcrypt.compare(password, user.passwordHash);
      if (isMatch) {
        return {
          valid: true,
          email: user.email,
          role: (user.role as "admin" | "editor") || "editor",
          name: user.name || "Content Editor",
          isSuperAdmin: false,
        };
      }
    }
  } catch (err) {
    console.error("[AUTH_DB_LOOKUP_ERROR]", err);
  }

  return {
    valid: false,
    email: cleanEmail,
    role: "editor",
    isSuperAdmin: false,
  };
}

