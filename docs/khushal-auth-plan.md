# Karya-Setu — Repo Audit & Implementation Plan (Khushal: Authentication & User Management)

**Owner:** Khushal  
**Branch:** `feat/khushal-auth-user-management` (branched from `origin/main` @ `ebb0be2`)  
**Date:** 7 December 2026  

---

## 1. Phase 0 — Repository Audit & Evidence

### Git & Remote Inspection
- **Remote:** `origin` → `https://github.com/lavishshakya/Karya-Setu.git` (default branch `main`)
- **Branches / PRs:** Only `main` exists on `origin` (`ebb0be2`). No feature branches or PRs exist remotely (`gh` CLI not installed locally).
- **Commit History (3 commits, all by `lavishshakya <lavishshakya066@gmail.com>`):**
  - `c32b0f2` — `feat(frontend): added frontend changes` (full React 19 + Vite + Tailwind v4 + React Router 7 frontend in `client/`, running on mock data)
  - `20e19a6` — `feat(backend): added backend template` (only `backend/.gitkeep`)
  - `ebb0be2` — `Added Readme` (`README.md`)
- **Limitations:** Unpushed local branches or commits on teammates' machines cannot be observed remotely. All file ownership and API contracts below are derived from `main` (`ebb0be2`) and the agreed 4-member team allocation.

### Baseline Checks & Local Environment
- **Runtime:** Node.js `v24.11.0`, npm `10.2.4` (`npm.cmd` in Windows PowerShell due to script execution policy), Git `2.56.1`.
- **MongoDB:** Local `mongod` is not installed and Docker daemon is not running (`docker info` exited 1). Automated backend tests will run against an isolated in-memory MongoDB (`mongodb-memory-server`) so tests remain hermetic and reproducible without external DB setup; local/dev runtime connects to `MONGODB_URI`.
- **Client Baseline (`client/`):**
  - `npm.cmd ci`: installed 121 packages cleanly.
  - `npm.cmd run lint` (`oxlint`): `Found 0 warnings and 0 errors.` across 89 files.
  - `npm.cmd run build` (`vite build`): succeeded in 5.84s.

### Current Frontend Auth & Profile Findings
1. [`client/src/lib/api.js`](../client/src/lib/api.js): Uses `VITE_API_URL` (`isMockMode = !BASE_URL`), reads Bearer token from `localStorage` (`ks_auth`), always sets `Content-Type: application/json` when `body` is passed (breaks `FormData` uploads), and does not include `credentials: 'include'` or refresh-token rotation handling.
2. [`client/src/context/AuthContext.jsx`](../client/src/context/AuthContext.jsx): Calls `POST /auth/login` and `POST /auth/register` expecting `{ token, user }` in live mode. `logout()` and `updateUser()` only mutate local state; there is no `/auth/me` session verification or `authLoading` state on startup.
3. [`client/src/features/auth/Register.jsx`](../client/src/features/auth/Register.jsx): Collects `password`, `experience`, `gstin`, etc., but `finish()` omits `password` (and `gstin`/`experience`) from the payload, uses only a 6-digit length check for OTP (`123456` demo button), and has no `try/finally` or server error rendering around `register()`.
4. [`client/src/features/auth/Login.jsx`](../client/src/features/auth/Login.jsx): Supports 4 role tabs (`worker`, `employer`, `admin`, `panchayat`), calls `login({ role, identifier, password })`, checks `from?.startsWith(homeFor(user.role))` (needs segment-boundary check against prefixes like `/worker-evil`).
5. [`client/src/app/RequireRole.jsx`](../client/src/app/RequireRole.jsx): Redirects immediately if `!user`; needs to wait for `authLoading` before redirecting on reload in live mode.
6. [`client/src/features/worker/Profile.jsx`](../client/src/features/worker/Profile.jsx) & [`client/src/features/employer/Company.jsx`](../client/src/features/employer/Company.jsx): Currently backed by `workerProfile` mock / local state and `updateUser({ company })`.
7. [`client/src/data/users.js`](../client/src/data/users.js): Defines canonical demo user shapes (`id`, `role`, `name`, `phone`, `email`, `district`, `skill`, `workerId`, `verified`, `company`, `title`, `panchayat`).

---

## 2. Team Ownership & Scope Matrix

| Contributor | Owned Scope | Interface / Contract with Auth | Touched by Khushal? |
| --- | --- | --- | --- |
| **Khushal** | Backend bootstrap (`backend/`), Registration, Login, Phone OTP, JWT + rotating refresh sessions, 4-role RBAC middleware, Worker/Employer own profiles, Password security, Private document upload/verification foundation, Auth tests & docs | Provides `User`, `WorkerProfile`, `EmployerProfile`, `VerificationDocument`, `authenticate`, `requireRole`, `requireActiveAccount`, `req.user` (`id`, `role`, `status`, `district`, `panchayat`), and canonical `{ token, user }` contract | **Yes (Owned)** |
| **Job Management Member** | Job CRUD, listing, search/filter, nearby jobs, recommendations | Consumes `authenticate`, `requireRole('employer')`, `req.user.id`, and worker profile skills/district/location | **No** (read-only) |
| **Vivek** | Applications, accept/reject candidates, attendance, work history | Consumes `authenticate`, `requireRole('worker' / 'employer')`, `req.user.id` and ownership checks | **No** (read-only) |
| **Utkarsh** | Payments, complaints, admin dashboard/users/statistics, Panchayat features, document review UI | Consumes `authenticate`, `requireRole('admin' / 'panchayat')`, `account.status`, jurisdiction (`district`/`panchayat`), and verification document model/contract | **No** (read-only) |
| **Other / Existing UI & AI** | Existing landing, AI rule engines (`features/ai/*`), navigation, layouts, i18n, charts | Preserved untouched; minimal additive changes only in `api.js`, `AuthContext.jsx`, `RequireRole.jsx`, `Login.jsx`, `Register.jsx`, `Profile.jsx`, `Company.jsx` | **Minimal auth/profile wiring only** |

---

## 3. Architecture & Data Model (`backend/`)

Modular monolith in `backend/` (ESM JavaScript matching `client/`):
- `backend/src/app.js`: Exportable Express app (CORS allowlist with credentials, Helmet security headers, JSON size limit, cookie parser, rate limiters, `/api` router, `/health`, central error handler).
- `backend/src/server.js`: Env validation, MongoDB connection, HTTP server startup, graceful shutdown.
- `backend/src/config/env.js` & `backend/src/config/db.js`: Validated configuration (`PORT`, `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, `CLIENT_ORIGIN`, `OTP_PEPPER`, `OTP_PROVIDER`, `UPLOAD_DIR`, etc.).
- **Models (`backend/src/models/`):**
  - `User.js`: `_id` serialized as string `id`, `name`, normalized E.164 `phone` (`+91XXXXXXXXXX`, unique), optional normalized `email` (partial unique index), `passwordHash` (`select: false`), `role` (`worker | employer | admin | panchayat`), `contractor` (boolean, employer only), `status` (`active | pending | suspended`), `phoneVerified` (boolean), `verified` (boolean, server-managed), `district`, `title`, `panchayat`, timestamps.
  - `WorkerProfile.js`: Unique `userId`, generated unique `workerId` (`KS-XX-YYYY-NNNNNN`), `primarySkill`, `skills[]`, `experience`, `expectedWage`, `languages[]`, `available`, `availability` (`days`, `shift`, `radiusKm`), `area`, `district`, `dob`, `bloodGroup`, `address`, `emergencyContact`, `about`, `history[]`, `certificates[]`, `verification` flags (`phone`, `aadhaar`, `skills`, `bank`, `police`), optional GeoJSON `location` (`2dsphere` index), `rating`, `reviews`, `jobsDone` (server-managed).
  - `EmployerProfile.js`: Unique `userId`, `company`, `contractor`, `businessType`, `gstin`, `udyam`, `district`, `address`, `about`, `contactPerson`, `verification` flags (`phone`, `gstin`, `udyam`, `address`, `licence`), `verified` / `verifiedPlus` (server-managed).
  - `OtpChallenge.js`: Normalized `phone`, `purpose` (`register | password_reset`), keyed HMAC-SHA256 `codeHash`, `proofHash`, `expiresAt` (TTL index + explicit expiry check), `consumedAt`, `verifiedAt`, `attempts`, `resendCount`, `lastSentAt`.
  - `RefreshSession.js`: `userId`, SHA-256 `tokenHash`, `familyId`, `expiresAt` (TTL + explicit check), `revokedAt`, `replacedByHash`, `userAgent`, `ip`.
  - `VerificationDocument.js`: `ownerId`, `ownerRole`, `docType` (`aadhaar_kyc | skill_certificate | bank_proof | police_verification | gstin | udyam | address_proof | labour_licence`), `originalName`, `mimeType`, `size`, `storageKey` (random UUID filename outside public root), `sha256`, `status` (`pending | approved | rejected`), `reviewReason`, `reviewerId`, `reviewedAt`, timestamps.

---

## 4. API Contract (Mounted at `/api`, matching `VITE_API_URL=http://localhost:5000/api`)

| Method & Path | Purpose | Auth / Access |
| --- | --- | --- |
| `GET /health` | Service & DB health check | Public |
| `POST /auth/otp/request` | Request 6-digit phone OTP (`register`) | Public, rate-limited + cooldown |
| `POST /auth/otp/verify` | Verify OTP & return short-lived `otpProof` bound to phone + purpose | Public, rate-limited + max attempts |
| `POST /auth/register` | Register `worker` or `employer` (`contractor` subtype), requires verified `otpProof`; returns `{ token, user }` + sets HttpOnly refresh cookie | Public (`worker` / `employer` only) |
| `POST /auth/login` | Authenticate by `phone` or `email` + `password` (`role` optional hint); returns `{ token, user }` + sets HttpOnly refresh cookie | Public, rate-limited |
| `GET /auth/me` | Return canonical sanitized `user` from current DB record | Authenticated (`authenticate`) |
| `POST /auth/refresh` | Rotate HttpOnly refresh cookie (with family replay detection); returns `{ token, user }` | Valid refresh cookie |
| `POST /auth/logout` | Revoke current refresh family & clear cookie | Refresh cookie / Authenticated |
| `PATCH /auth/password` | Verify current password, rehash new password, revoke all refresh sessions | Authenticated |
| `GET /users/me/profile` | Fetch own `user` + `WorkerProfile` or `EmployerProfile` | `worker` or `employer` |
| `PATCH /users/me/profile` | Update allowlisted own profile fields (blocks `verified`, `role`, `status`, `rating`, `workerId`, etc.) | `worker` or `employer` |
| `POST /users/me/documents` | Multipart upload (size limit + MIME + magic-byte validation), private disk storage | `worker` or `employer` |
| `GET /users/me/documents` | List own submitted verification documents (sanitized, no internal storage keys) | `worker` or `employer` |
| `GET /users/me/documents/:id` | Authorized private download stream | Owner or `admin` |
| `GET /verify/:workerId` | Public QR verification summary (non-sensitive fields only) | Public |

---

## 5. Planned File Changes

- **New Backend (`backend/`):** `package.json`, `.env.example`, `.gitignore`, `src/app.js`, `src/server.js`, `src/config/*`, `src/models/*`, `src/middleware/*`, `src/services/*`, `src/routes/*`, `src/utils/*`, `src/seeds/devSeed.js`, `tests/*.test.js`.
- **Frontend Auth & Profile Integration (`client/src/`):**
  - `lib/api.js` (FormData support, in-memory token + `ks_auth` sanitized cache compatibility, `credentials: 'include'`, single-flight 401 refresh)
  - `context/AuthContext.jsx` (`authLoading` state, `/auth/me` + `/auth/refresh` bootstrap, live `logout`, live `updateUser`, isolated mock mode)
  - `app/RequireRole.jsx` (handle `authLoading` without premature redirect)
  - `features/auth/Register.jsx` (live OTP request/verify/resend, send `password`/`experience`/`gstin`/`otpProof`, 12-char password policy, error & `finally` handling)
  - `features/auth/Login.jsx` (segment-safe internal `from` redirect, role-trusted navigation)
  - `features/worker/Profile.jsx` & `features/employer/Company.jsx` (live profile load/save + private document upload when `!isMockMode`, preserving mock mode & existing UI)
  - `features/worker/VerifyWorker.jsx` (live lookup via `GET /verify/:workerId` when `!isMockMode`, preserving mock fallback)
- **Docs:** `docs/khushal-auth-plan.md`, `docs/AUTH_CONTRACT.md` (team handoff contract & startup/testing guide).
