# Karya-Setu — Authentication & User Management Handoff Contract

**Module Owner:** Khushal  
**Branch:** `feat/khushal-auth-user-management`  
**Base URL:** `VITE_API_URL` (default `http://localhost:5000/api`)

---

## 1. Middleware & Request Identity for Contributors

Import or read the auth helpers from `app.locals.auth` (`createAuthMiddleware(config)` in [`backend/src/middleware/auth.js`](../backend/src/middleware/auth.js)):

- `authenticate`: Verifies the `HS256` Bearer JWT (`Authorization: Bearer <token>`), checks `issuer`, `audience`, `exp`, and `tokenVersion`, and loads the live `User` record from MongoDB.
  - Missing/invalid/expired/revoked token → `401`
  - Account `status === 'suspended'` → `403`
  - Sets canonical `req.user`:
    ```js
    {
      id: string,          // MongoDB User._id as string
      role: 'worker' | 'employer' | 'admin' | 'panchayat',
      status: 'active' | 'pending' | 'suspended',
      contractor: boolean, // true only for contractor employers
      district: string,
      panchayat: string | undefined,
      verified: boolean,
      phoneVerified: boolean,
    }
    ```
- `requireRole(...roles)`: Enforces `req.user.role` against allowed roles (`403` on mismatch). Always enforce resource ownership in domain routes (e.g., verify `job.employerId === req.user.id`).
- `requireActiveAccount`: Rejects non-`active` accounts (`403`).

### Contributor Integration Matrix

| Contributor | Endpoints / Features (Outside Auth Scope) | Expected Auth Middleware & Fields |
| --- | --- | --- |
| **Job Management** | Job CRUD, search/filter, nearby jobs, recommendations | `authenticate`, `requireRole('employer')` for mutations; `req.user.id` as `employerId`; read `WorkerProfile.skills`, `district`, `location` |
| **Vivek** | Applications, accept/reject candidates, attendance, work history | `authenticate`, `requireRole('worker')` / `requireRole('employer')`; verify `application.workerId === req.user.id` or `job.employerId === req.user.id` |
| **Utkarsh** | Payments, complaints, admin user management & stats, Panchayat portal, document verification review | `authenticate`, `requireRole('admin')` or `requireRole('panchayat')`; read `User.status`, `User.district`, `User.panchayat`; admin verification review updates `VerificationDocument` (`status`, `reviewerId`, `reviewedAt`, `reviewReason`) and corresponding `WorkerProfile` / `EmployerProfile` / `User.verified` flags |

---

## 2. Canonical Endpoints Implemented

### Health
- `GET /health` & `GET /api/health` → `200 { status: "ok", service: "karya-setu-api", dbConnected: true }`

### OTP & Registration
- `POST /api/auth/otp/request` (`{ phone, purpose?: "register" }`) → `200 { sent: true, expiresInSeconds, resendAfterSeconds }` (rate-limited, 30s resend cooldown; returns `503` if `OTP_PROVIDER=disabled`)
- `POST /api/auth/otp/verify` (`{ phone, purpose?: "register", code }`) → `200 { verified: true, otpProof, expiresInSeconds }` (max 5 attempts, timing-safe HMAC check)
- `POST /api/auth/register` (`{ role: "worker"|"employer", contractor?, name, phone, email?, password, district?, skill?, experience?, company?, gstin?, otpProof }`) → `201 { token, user }` + `HttpOnly` cookie `ks_refresh`
  - Public signup for `admin` or `panchayat` returns `403`.
  - Minimum password length: 12 characters (max 72 UTF-8 bytes), hashed with bcrypt (`cost=12` in dev/prod).

### Session & Password Management
- `POST /api/auth/login` (`{ identifier, password, role? }`) → `200 { token, user }` + `HttpOnly` cookie `ks_refresh`
  - Accepts normalized Indian mobile (`9829041212`, `+91 98290 41212`, etc.) or email.
- `GET /api/auth/me` (Bearer token) → `200 { user }`
- `POST /api/auth/refresh` (`ks_refresh` cookie, origin-checked) → `200 { token, user }` + rotated `ks_refresh` cookie (reuse of an already-rotated refresh token revokes the entire token family)
- `POST /api/auth/logout` (`ks_refresh` cookie, origin-checked) → `204`, revokes refresh family & clears cookie
- `PATCH /api/auth/password` (Bearer token, `{ currentPassword, newPassword }`) → `200 { message }`, increments `tokenVersion` and revokes all refresh sessions

### Own Profiles & Private Verification Documents
- `GET /api/users/me/profile` (`worker` | `employer`) → `200 { user, profile }`
- `PATCH /api/users/me/profile` (`worker` | `employer`) → `200 { user, profile }` (strict allowlist; rejects `role`, `status`, `verified`, `workerId`, `rating`, `reviews`, `jobsDone`, etc. with `403`)
- `POST /api/users/me/documents` (`worker` | `employer`, `multipart/form-data` with `docType` + `file`) → `201 { document }` (5 MB limit, magic-byte check for JPEG/PNG/WebP/PDF, private UUID storage outside static webroot)
- `GET /api/users/me/documents` (`worker` | `employer`) → `200 { documents }`
- `GET /api/users/me/documents/:id` (document owner or `admin`) → binary file stream (`X-Content-Type-Options: nosniff`)
- `GET /api/verify/:workerId` (public) → `200 { worker }` (non-PII QR verification summary)

---

## 3. Startup & Testing

### Backend (`backend/`)
1. Copy [`backend/.env.example`](../backend/.env.example) to `backend/.env` and set strong random 32+ char secrets for `JWT_ACCESS_SECRET` and `OTP_PEPPER`, plus `MONGODB_URI`.
2. Install dependencies: `npm install`
3. Provision local dev accounts (Worker, Employer, Admin, Panchayat): `npm run seed`
   - Optionally set `SEED_ADMIN_PASSWORD`, `SEED_PANCHAYAT_PASSWORD`, `SEED_DEMO_PASSWORD` (12+ chars) in `.env` before running, or read the one-time generated passwords printed in stdout.
4. Start dev server: `npm run dev`
5. Run automated tests (uses isolated `mongodb-memory-server`): `npm test`

### Frontend (`client/`)
- **Mock Mode (default):** Leave `VITE_API_URL` unset in `client/.env`. Demo login and local mock data remain intact.
- **Live Mode:** Set `VITE_API_URL=http://localhost:5000/api` in `client/.env` and run `npm run dev`.
