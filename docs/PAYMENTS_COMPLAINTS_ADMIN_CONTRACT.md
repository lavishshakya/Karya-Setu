# Karya-Setu — Payments, Complaints, Admin & Panchayat Contract

**Module owner:** Utkarsh
**Branch:** `feat/utkarsh-payments-complaints-admin`
**Base URL:** `VITE_API_URL` (e.g. `http://localhost:5000/api`)
**Builds on:** [`AUTH_CONTRACT.md`](AUTH_CONTRACT.md) (`authenticate`, `requireRole`, `requireActiveAccount`, `req.user`)

Every endpoint below requires `Authorization: Bearer <token>`. Errors use the shared shape
`{ code, message, errors? }`, where `errors` maps field names to messages (422 validation).

---

## 1. Payments — records, status, history

A **payment** is one wage record: one employer → one worker for one wage period.
`gross = round(days × rate)`, `net = gross − deductions`. Wages are **due 7 days after the period
ends** (Payment of Wages Act); `overdue` and `onTime` are computed from `dueDate`.

### Status machine

| From → To (employer) | `processing` | `paid` | `failed` | `cancelled` |
| --- | :-: | :-: | :-: | :-: |
| `pending` | ✓ | ✓ | | ✓ |
| `processing` | | ✓ | ✓ | |
| `failed` | ✓ | ✓ | | ✓ |
| `disputed` | | ✓ | | |

- `disputed` is set only by filing a complaint linked to the payment (see §2).
- Admins may set **any** status, with a mandatory note (audit-logged).
- Workers never change status directly.
- Every change is appended to `statusHistory: [{ status, at, byRole, note }]`.

### Endpoints

| Method & path | Who | Notes |
| --- | --- | --- |
| `GET /payments` | worker (own), employer (own), admin (all) | Query: `status` (comma list), `overdue=true`, `from`, `to` (period end), `q`, `page`, `limit`; admin also `employerId`, `workerId`. → `{ payments, total, page, pages, limit }` |
| `GET /payments/summary` | same scoping | → `{ summary: { byStatus, monthly[6], paidInPeriod, outstanding, overdue, onTimeRate, avgRate, workers, employers } }` |
| `GET /payments/:id` | parties or admin | 404 for anyone else |
| `POST /payments` | employer (active) | `{ workerCode, periodStart, periodEnd, days, rate, deductions?, method?, jobTitle?, note?, dueDate? }`. `workerCode` is the worker's Karya Setu ID (`KS-RJ-2026-004512`). Rejects overlapping periods for the same worker (409 `OVERLAPPING_PAYMENT`), days > period length, deductions > gross, future periods. |
| `PATCH /payments/:id` | employer | Edit a **pending** record only (409 otherwise). |
| `PATCH /payments/:id/status` | employer, admin | `{ status, method?, reference?, note? }`. `reference` is the UPI/UTR number. |
| `POST /payments/bulk-status` | employer | `{ ids[], status: 'processing'|'paid', method?, reference?, note? }` → `{ updated, skipped, total }` |

> Marking a payment **paid** records that the employer paid; no money moves through Karya Setu.

**Integration points for teammates**

- *Attendance (Vivek):* payroll can be generated from verified attendance by calling
  `POST /payments` with `days` = days present in the period.
- *Jobs:* `jobId` (ObjectId) and `jobTitle` are stored on each payment, ready to link to the Job model.

---

## 2. Complaints — registration and management

Categories: `Payment not received`, `Wage lower than agreed`, `Unsafe working conditions`,
`Harassment or abuse`, `Fraudulent job posting`, `Worker no-show`, `Other`.
Statuses: `open → in-review → escalated → resolved` (admins can reopen).
Each complaint has a **72-hour SLA**; `sla.state` is `running | breached | external | closed`.
Priority defaults from category and amount (harassment → `critical`), and admins can change it.

### Who sees what

| Viewer | Sees | Hidden |
| --- | --- | --- |
| Complainant | own complaints | admin internal notes |
| Respondent (`againstUserId`) | complaints against them | complainant identity if `anonymous`, evidence, internal notes |
| Panchayat | complaints filed by workers linked in its village registry | internal notes |
| Admin | everything | — |

Anyone else gets **404** (ids can't be probed).

### Endpoints

| Method & path | Who | Notes |
| --- | --- | --- |
| `POST /complaints` | worker, employer | JSON or `multipart/form-data`. Fields: `category`, `description` (15+ chars), `against`, `amount?`, `title?`, `anonymous?`, `paymentId?`; files: `evidence` (≤ 3; JPEG/PNG/WebP/PDF, magic-byte checked, private storage). With `paymentId`, the other party and amount are filled in and the payment becomes `disputed`. An `against` value that is a Worker ID links the worker as respondent. Rate-limited. |
| `GET /complaints` | all roles (scoped) | worker/employer: `scope=mine|against|all`. Filters: `status` (or `active`), `category`, `priority`, `sla=breached`, `q`, admin `district`. → `{ complaints, counts, total, page, pages }` |
| `GET /complaints/stats` | admin, panchayat | `{ byStatus, active, slaBreached, byCategory, avgResolutionHours, wagesRecovered, monthly }` |
| `GET /complaints/:id` | parties, panchayat, admin | |
| `POST /complaints/:id/comments` | parties, panchayat, admin | `{ message, internal? }`. Only admins may post `internal: true`. Closed cases accept admin notes only. |
| `PATCH /complaints/:id` | admin | `{ status?, priority?, assignToMe?, outcome?, note? }`. Resolving requires `outcome`. |
| `GET /complaints/:id/evidence/:fileId` | complainant, panchayat, admin | Binary stream, `nosniff` |

**Resolution side effects on a linked `disputed` payment:** `Paid in full` → `paid`;
`Complaint not upheld` → the status it had before the dispute. Other outcomes leave it for an
admin to set. Outcomes `Paid in full` / `Partial settlement agreed` count towards `wagesRecovered`.

---

## 3. Admin — dashboard, statistics, user management

All `/admin/*` routes: `requireRole('admin')`.

| Method & path | Notes |
| --- | --- |
| `GET /admin/stats` | Users by role/status, registrations (12 months), users by district, verification queue (count, avg wait), complaint stats, payment summary, recent activity |
| `GET /admin/activity` | Audit log (`type`, `page`, `limit`) |
| `GET /admin/users` | Filters: `role`, `status`, `verified`, `district`, `filter=pendingDocs|flagged`, `q` (name, email, phone, Worker ID, company, GSTIN), `page`, `limit`. Each user carries `risk` (0–100) and `riskReasons`. |
| `GET /admin/users/:id` | User, profile, documents, complaints filed/against, payment summary |
| `PATCH /admin/users/:id/status` | `{ status: active|pending|suspended, reason }`. Suspension needs a reason, bumps `tokenVersion` and revokes refresh sessions (signed out immediately). Admin accounts and yourself can't be changed. |
| `PATCH /admin/users/:id/verification` | `{ verified }` — sets the badge on `User` (and `EmployerProfile`) |
| `POST /admin/users/bulk` | `{ ids[], action: verify|suspend|reinstate, reason? }` → `{ updated, skipped }` |
| `GET /admin/documents` | Verification queue (`status`, default `pending`, oldest first) with owner summary |
| `PATCH /admin/documents/:id` | `{ status: approved|rejected, reason }` (reason required to reject). Updates `VerificationDocument` and the profile flags below. |
| `GET /admin/payments/overdue-employers` | Top employers by overdue wages |

**Document review → profile flags**

| Worker doc | Flag | Employer doc | Flag |
| --- | --- | --- | --- |
| `aadhaar_kyc` | `verification.aadhaar` → also `User.verified` | `gstin` | `verification.gstin` |
| `skill_certificate` | `verification.skills` | `udyam` | `verification.udyam` |
| `bank_proof` | `verification.bank` | `address_proof` | `verification.address` |
| `police_verification` | `verification.police = verified` | `labour_licence` | `verification.licence` → `verifiedPlus` |

An employer becomes `verified` once GSTIN or Udyam is approved. Approvals only turn flags on;
a rejection never removes an earlier approval.

**Risk score (rule-based, explainable):** +25 per open complaint against the account (max 50),
+15 per upheld past complaint (max 30), +15 per rejected document (max 30), +15 unverified phone,
+10 unverified identity, +20 suspended; capped at 100.

---

## 4. Panchayat — village registry, schemes, events

All `/panchayat/*` routes: `requireRole('panchayat')`, scoped to the official's
`User.panchayat` + `User.district` (403 `NO_JURISDICTION` if unset). Records from other
panchayats return 404.

| Method & path | Notes |
| --- | --- |
| `GET /panchayat/overview` | Registered / employed / seeking / idle 30+ days / no e-Shram / enrolments, ward employment, local skills, person-days (6 months, from linked workers' wage records), idle list, wages paid, complaint counts, upcoming events |
| `GET /panchayat/members` | Filters: `status`, `ward`, `noEShram=true`, `idle=true`, `q` |
| `POST /panchayat/members` | `{ name, age, gender, ward, skill, phone?, income?, eShram?, status?, lastWorkedAt?, workerCode? }`. `workerCode` links a platform worker (same district, one registry per worker). |
| `GET/PATCH/DELETE /panchayat/members/:id` | `workerCode: ''` unlinks. Switching to `seeking` stamps `lastWorkedAt`. |
| `GET /panchayat/members/:id/eligibility` | Every scheme with `eligible`, `reasons`, `enrolled` |
| `POST /panchayat/members/:id/enrolments` | `{ schemeId }` — server checks eligibility (422 with reasons). e-Shram also sets `eShram`. |
| `DELETE /panchayat/members/:id/enrolments/:schemeId` | |
| `GET /panchayat/schemes` | Catalog with `enrolled` / `eligible` counts for this panchayat |
| `POST /panchayat/eligibility` | `{ age, skill, income }` → eligibility per scheme |
| `GET/POST /panchayat/events`, `DELETE /panchayat/events/:id` | Camps, job fairs, training (`kind: Camp|Job fair|Training`, date today or later) |

`daysIdle` uses the later of `lastWorkedAt` and the linked worker's latest wage-period end.
The scheme rules live in `backend/src/data/schemes.js`; keep them in sync with `client/src/data/panchayat.js`.

---

## 5. Running it locally

```bash
cd backend
cp .env.example .env   # set JWT_ACCESS_SECRET, OTP_PEPPER and (optionally) SEED_*_PASSWORD
npm install
npm run dev:memory     # in-memory MongoDB + demo data, no MongoDB install needed
```

`npm run dev:memory` seeds the four demo accounts plus demo payments, complaints, a verification
queue and a village registry (see `src/seeds/demoData.js`). `npm run seed` adds the same data to a real
`MONGODB_URI`. Then in `client/`, set `VITE_API_URL=http://localhost:<PORT>/api` and run `npm run dev`.

> **macOS:** AirPlay Receiver listens on port 5000. Set `PORT=5050` in `backend/.env` (and the matching
> `VITE_API_URL`) or turn off AirPlay Receiver in System Settings.

Tests (`npm test`) cover scoping, transitions, validation, evidence upload, anonymity, SLA stats,
suspension/session revocation, document review flags and panchayat jurisdiction.

### Frontend

Each page keeps its mock-mode implementation and renders a live version when `VITE_API_URL` is set:

| Page | Live component |
| --- | --- |
| Worker / employer Payments | `features/lifecycle/live/LivePayments.jsx` |
| Worker / employer Complaints | `features/lifecycle/live/LiveComplaints.jsx` |
| Admin dashboard, Users, Disputes | `features/admin/live/*.jsx` |
| Admin Payments (new, `/admin/payments`) | `features/admin/Payments.jsx` (mock + live) |
| Panchayat dashboard, Village workers, Schemes | `features/panchayat/live/*.jsx` |

API wrappers live in `client/src/api/`; `useResource` (`client/src/lib/useResource.js`) handles loading and errors.
