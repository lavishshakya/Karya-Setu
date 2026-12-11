# Karya-Setu Reinforcement Learning Job Recommendation Plan

## Phase 1: Existing Codebase Analysis

### Current Recommendation Architecture
1. **Frontend**:
   - `client/src/features/worker/Dashboard.jsx` requests `jobsApi.recommended({ limit: 3, excludeApplied: 'true' })` and opens `JobDetail` drawer.
   - `client/src/features/worker/FindJobs.jsx` offers `All jobs`, `Nearby`, and `For you` (`jobsApi.recommended`) views using `JobCard.jsx` (`match = { score, distance, reasons, fraud }`).
   - `client/src/features/ai/engine/recommend.js` serves client mock-mode fallback scoring.
   - `client/src/features/admin/` (`Dashboard.jsx`, `Analytics.jsx`) uses Recharts (`ResponsiveContainer`, `LineChart`, `BarChart`, `AreaChart`), `ChartCard`, `StatTile`, `Tabs`, `Modal`, `LoadState`, and `Badge`.
2. **Backend (`backend/`)**:
   - `backend/src/services/jobIntelligence.js` implements rule-based `scoreJobForWorker(workerProfile, job, originOverride)`:
     - Weighted sum: `0.30 * skillFit + 0.20 * primaryMatch + 0.20 * nearScore + 0.15 * payScore + 0.10 * prefScore + 0.05 * trustScore`.
     - Computes `haversineKm`, match percentage (`0-100`), distance, and top human-readable `reasons`.
   - `backend/src/routes/jobRoutes.js` exposes `GET /api/jobs/recommended` (`requireRole('worker')`):
     - Filters `Job` by `status: 'active'`, `'fraud.level': { $ne: 'high' }`, `$expr: { $lt: ['$hired', '$workersNeeded'] }`, plus optional `excludeApplied=true`.
     - Returns `{ jobs, total, profileUsed }`.
   - Models used: `Job`, `JobApplication` (`stages: applied, viewed, shortlisted, hired, rejected, withdrawn`), `Attendance` (`present, absent, half`), `WorkerProfile` (`primarySkill, skills, experience, expectedWage, availability.shift, availability.radiusKm, location, rating, jobsDone`).
3. **Architecture Decision**:
   - Keep **Python + PyTorch** RL training, simulation, evaluation, checkpoints, plots, and FastAPI inference completely isolated in `rl_engine/`.
   - Keep **Node.js + Express + MongoDB** business logic intact; call `rl_engine` over HTTP (`RL_SERVICE_URL`) with a short timeout and automatic fallback to `scoreJobForWorker` if unavailable or untrained.
   - Always preserve hard eligibility constraints (active status, open slots, non-high-risk fraud, employer authorization, worker privacy) inside Node.js before and after RL ranking.

---

## Phase 2: Reinforcement Learning Environment Formulation (MDP + Contextual Bandit)

### 1. Agent & Environment
- **Agent**: Adaptive Job Recommendation Agent (`KaryaSetuRLAgent`).
- **Environment**: `KaryaSetuJobEnv` modeling workers arriving in sequential recommendation sessions, available candidate jobs, interaction feedback, and delayed application/completion outcomes.

### 2. State Representation (`s_t in R^24`)
Pairwise/context features encoded deterministically in `[0, 1]` / `[-1, 1]`:
- Worker features: experience (normalized), expected wage (normalized), worker rating, completed jobs count, preferred shift match indicator, willingness/radius.
- Job features: normalized job wage, ratio `wage / expectedWage`, normalized distance vs preferred radius (`clamp(dist / max(radius,1), 0, 2)`), job type match / urgency, employer verified flag, employer rating, remaining vacancy ratio `(workersNeeded - hired) / workersNeeded`, fraud risk penalty (`low=0, medium=0.5`).
- Compatibility & history context: primary skill exact match, skill overlap Jaccard/coverage ratio, experience fit gap, category affinity from recent positive worker interactions, category fatigue/dismissal penalty from current session history, session step index (`t / horizon`), prior acceptance rate, prior completion rate.

### 3. Action Space & Dynamic Action Masking
- At step `t`, candidate set `C_t` has up to `M` eligible candidate jobs (e.g. `M = 12` padded slots).
- Action `a_t in {0, ..., M - 1}` picks one eligible candidate index `j in C_t`.
- Ineligible/closed/full/high-fraud/already-applied jobs receive mask `mask[j] = 0` (`-inf` logit before `argmax`), guaranteeing invalid jobs are never selected.

### 4. Reward Function (Bounded, Non-Leaking, No Double Counting)
Terminal/event credit assignment tracked per `(workerId, jobId)` interaction lifecycle so a single job cannot emit duplicate stage rewards:
- Job viewed (`viewed`): `+1.0`
- Application submitted (`applied`): `+5.0`
- Employer accepts (`hired` / accepted): `+10.0`
- Job completed (`completed` via verified completion/attendance): `+20.0`
- Explicit recommendation dismissal (`dismissed`): `-3.0`
- Application rejected (`rejected`): `-5.0`
- Passive unclicked impression: `0.0` (never treated as negative feedback).
- Reward normalization scale factor (`0.05` optional for neural TD stability) or exact unscaled evaluation reporting.

### 5. Sequential MDP vs Contextual Bandit Baseline
- **Contextual Bandit Baseline (LinUCB / Neural-Greedy contextual step)**: Assumes single-step `r_t(s_t, a_t)` with `gamma = 0` and no sequential session transition dependency.
- **Sequential MDP (`gamma > 0`, e.g., `0.90`)**: Session horizon `T` steps where each recommendation updates the worker's sequential session state (seen categories, dismissal fatigue, cumulative fatigue, remaining active slots, evolving preference belief) so delayed acceptance/completion and avoiding repetitive rejected categories optimize cumulative multi-step episode reward `G_t = sum_{k=0}^{T-t-1} gamma^k r_{t+k+1}`.

---

## Phased File Plan

### `rl_engine/` (Python + PyTorch)
- `rl_engine/requirements.txt`
- `rl_engine/env/schema.py` — Domain data structures & eligibility validation
- `rl_engine/env/state_encoder.py` — Deterministic numerical/categorical feature encoder + tabular state discretizer
- `rl_engine/env/reward.py` — Deduplicated event reward calculator (`RewardTracker`)
- `rl_engine/env/simulator.py` — Reproducible marketplace simulator (clearly labeled synthetic data with chronological train/val/test split)
- `rl_engine/env/karya_setu_env.py` — Gymnasium-style MDP environment with dynamic candidate masking
- `rl_engine/agents/baselines.py` — Rule-Based baseline (`score_job_for_worker`) & Contextual Bandit (LinUCB) baseline
- `rl_engine/agents/q_learning.py` — Tabular Q-Learning agent with epsilon-greedy & Bellman updates
- `rl_engine/agents/replay_buffer.py` — Uniform `ReplayBuffer` & `PrioritizedReplayBuffer` (SumTree + IS weights `w_i`)
- `rl_engine/agents/networks.py` — PyTorch `QNetwork` (MLP scoring worker-candidate state-action pairs)
- `rl_engine/agents/dqn.py` — Standard DQN (online net, target net, hard/soft updates, masked action selection, save/load)
- `rl_engine/agents/double_dqn.py` — Double DQN (`Q_target(s', argmax_a' Q_online(s', a'))`)
- `rl_engine/train.py` — Reproducible fixed-seed training runner saving checkpoints & training logs
- `rl_engine/evaluate.py` — Chronological offline/simulated evaluation & matplotlib report generator
- `rl_engine/server.py` — FastAPI service (`/health`, `/recommend`, `/metrics`, `/demo/compare`, `/train`)
- `rl_engine/tests/` — Comprehensive `pytest` suite (`test_env.py`, `test_q_learning.py`, `test_dqn_and_per.py`, `test_server.py`)

### `backend/` (Node.js + Express + MongoDB)
- `backend/src/config/env.js` — Add `rlServiceUrl`, `rlTimeoutMs`
- `backend/src/models/RecommendationEvent.js` — Deduplicated impression/click/dismiss/apply/outcome log for RL & feedback without double counting
- `backend/src/services/rlService.js` — HTTP client to Python `rl_engine` with circuit-safe fallback to `scoreJobForWorker`
- `backend/src/routes/rlRoutes.js` — `/api/rl/events`, `/api/rl/metrics`, `/api/rl/demo/compare`, `/api/rl/train` (admin-restricted training/model ops)
- `backend/src/routes/jobRoutes.js` — Enhance `GET /api/jobs/recommended` with optional RL ranking + fallback metadata (`recommendationMeta`)
- `backend/src/routes/applicationRoutes.js` — Emit non-duplicated RL outcome events on stage updates (`shortlisted`, `hired`, `rejected`, `completed`)
- `backend/src/app.js` — Mount `/api/rl`
- `backend/tests/rl.test.js` — Integration tests for fallback, eligibility filtering, feedback dedup, and admin RBAC

### `client/` (React + Vite)
- `client/src/api/rl.js` — API client for `/api/rl/*`
- `client/src/features/worker/Dashboard.jsx` & `FindJobs.jsx` & `JobCard.jsx` — RL recommendation badge/explanation, policy source indicator, and explicit Helpful / Not Interested (`dismissed`) feedback actions
- `client/src/features/admin/RLDemo.jsx` — Academic RL Demonstration Dashboard (MDP formalization, Agent/Env specs, Reward & Loss curves, DQN vs Double DQN, Uniform vs PER replay, Rule-Based vs RL charts, Interactive Worker/Jobs comparison, Admin retrain control, clear Real vs Simulated distinction)
- `client/src/App.jsx` & `client/src/app/navigation.js` — Mount `/admin/rl` route & navigation item
