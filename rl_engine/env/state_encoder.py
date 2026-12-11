from __future__ import annotations

import math
from typing import List, Sequence, Tuple

import numpy as np

from .schema import JobCandidate, SessionContext, WorkerContext, haversine_km, is_job_eligible

FEATURE_NAMES: Tuple[str, ...] = (
    "skill_overlap",
    "primary_match",
    "experience_fit",
    "wage_ratio",
    "wage_surplus_tanh",
    "wage_norm",
    "near_score",
    "within_radius",
    "shift_match",
    "employer_verified",
    "employer_rating",
    "fraud_penalty",
    "vacancy_ratio",
    "urgent_flag",
    "worker_exp_norm",
    "worker_rating_norm",
    "worker_jobs_done_norm",
    "job_type_daily",
    "job_type_contract_monthly",
    "session_category_affinity",
    "session_category_fatigue",
    "session_step_ratio",
    "worker_hist_accept_rate",
    "worker_hist_completion_rate",
)

FEATURE_DIM = len(FEATURE_NAMES)


def compute_distance_km(worker: WorkerContext, job: JobCandidate) -> float:
    if job.distance_km is not None:
        return max(0.0, float(job.distance_km))
    return haversine_km(worker.lat, worker.lng, job.lat, job.lng)


def encode_pair(
    worker: WorkerContext,
    job: JobCandidate,
    session: SessionContext | None = None,
) -> np.ndarray:
    """Encode (worker, session, candidate job) into a bounded float32 vector in R^24."""
    sess = session or SessionContext()

    worker_skills = {s.strip().lower() for s in (worker.skills or []) if s and s.strip()}
    if worker.primary_skill:
        worker_skills.add(worker.primary_skill.strip().lower())
    job_skills = {s.strip().lower() for s in (job.skills or []) if s and s.strip()}

    if not job_skills:
        skill_overlap = 0.65
    else:
        overlap = sum(
            1
            for js in job_skills
            if js in worker_skills or any(ws in js or js in ws for ws in worker_skills)
        )
        skill_overlap = overlap / max(1, len(job_skills))

    primary = (worker.primary_skill or "").strip().lower()
    cat = (job.category or "").strip().lower()
    title = (job.title or "").strip().lower()
    primary_match = (
        1.0
        if primary and (primary == cat or primary in title or primary in job_skills)
        else 0.0
    )

    exp_req = max(0.0, float(job.experience_years or 0.0))
    experience_fit = 1.0 if exp_req <= 0.0 else min(1.0, max(0.0, worker.experience) / exp_req)

    expected_wage = max(100.0, float(worker.expected_wage or 600.0))
    job_wage = max(0.0, float(job.wage or 0.0))
    wage_ratio = min(2.0, job_wage / expected_wage) / 2.0
    wage_surplus_tanh = math.tanh((job_wage - expected_wage) / 250.0)
    wage_norm = min(1.0, job_wage / 2000.0)

    dist_km = compute_distance_km(worker, job)
    radius_km = max(1.0, float(worker.radius_km or 15.0))
    near_score = max(0.0, 1.0 - dist_km / (radius_km * 1.6))
    within_radius = 1.0 if dist_km <= radius_km else 0.0

    shift_match = (
        1.0
        if worker.shift_pref == "flexible"
        or job.shift == "flexible"
        or worker.shift_pref == job.shift
        else 0.0
    )
    employer_verified = 1.0 if job.employer_verified else 0.0
    employer_rating = min(1.0, max(0.0, float(job.employer_rating or 4.0) / 5.0))
    fraud_penalty = (
        1.0 if job.fraud_level == "high" else 0.5 if job.fraud_level == "medium" else 0.0
    )

    needed = max(1, int(job.workers_needed or 1))
    vacancy_ratio = max(0.0, min(1.0, (needed - int(job.hired or 0)) / needed))
    urgent_flag = 1.0 if job.urgent else 0.0

    worker_exp_norm = min(1.0, max(0.0, float(worker.experience) / 15.0))
    worker_rating_norm = min(1.0, max(0.0, float(worker.rating) / 5.0))
    worker_jobs_done_norm = min(1.0, max(0.0, float(worker.jobs_done) / 50.0))

    job_type_daily = 1.0 if job.job_type == "daily" else 0.0
    job_type_contract_monthly = 1.0 if job.job_type in ("contract", "monthly") else 0.0

    base_aff = float(worker.category_affinity.get(job.category, 0.5))
    pos_clicks = sess.category_positive.get(job.category, 0)
    dismiss_count = sess.category_dismissals.get(job.category, 0)
    session_category_affinity = max(0.0, min(1.0, base_aff + 0.15 * pos_clicks - 0.12 * dismiss_count))
    session_category_fatigue = min(1.0, dismiss_count / 3.0)
    session_step_ratio = min(1.0, sess.step_index / max(1, sess.max_steps))

    worker_hist_accept_rate = max(0.0, min(1.0, float(worker.hist_accept_rate)))
    worker_hist_completion_rate = max(0.0, min(1.0, float(worker.hist_completion_rate)))

    return np.array(
        [
            skill_overlap,
            primary_match,
            experience_fit,
            wage_ratio,
            wage_surplus_tanh,
            wage_norm,
            near_score,
            within_radius,
            shift_match,
            employer_verified,
            employer_rating,
            fraud_penalty,
            vacancy_ratio,
            urgent_flag,
            worker_exp_norm,
            worker_rating_norm,
            worker_jobs_done_norm,
            job_type_daily,
            job_type_contract_monthly,
            session_category_affinity,
            session_category_fatigue,
            session_step_ratio,
            worker_hist_accept_rate,
            worker_hist_completion_rate,
        ],
        dtype=np.float32,
    )


def encode_candidate_set(
    worker: WorkerContext,
    candidates: Sequence[JobCandidate],
    session: SessionContext | None = None,
    max_candidates: int = 12,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Encode variable candidate job list up to max_candidates.
    Returns:
      features: float32 array of shape (max_candidates, FEATURE_DIM)
      mask: bool array of shape (max_candidates,) where True means valid eligible candidate.
    """
    sess = session or SessionContext()
    features = np.zeros((max_candidates, FEATURE_DIM), dtype=np.float32)
    mask = np.zeros((max_candidates,), dtype=bool)

    for idx, job in enumerate(candidates[:max_candidates]):
        eligible = is_job_eligible(
            job,
            applied_job_ids=sess.applied_job_ids,
            dismissed_job_ids=sess.dismissed_job_ids,
        )
        features[idx] = encode_pair(worker, job, sess)
        mask[idx] = eligible

    return features, mask


def discretize_state_action(feature_vec: np.ndarray) -> Tuple[int, ...]:
    """
    Compact discretized state-action bucket tuple for Tabular Q-Learning.
    Buckets key matching dimensions into 4 x 2 x 3 x 3 x 2 x 2 = 288 interpretable states:
      (skill_bucket[0..3], primary[0..1], wage_bucket[0..2], near_bucket[0..2],
       verified_clean[0..1], fatigue_bucket[0..1])
    """
    skill_overlap = float(feature_vec[0])
    primary_match = float(feature_vec[1])
    wage_ratio = float(feature_vec[3]) * 2.0  # restore job.wage / expected_wage
    near_score = float(feature_vec[6])
    verified = float(feature_vec[9])
    fraud = float(feature_vec[11])
    fatigue = float(feature_vec[20])

    skill_b = 3 if skill_overlap >= 0.85 else 2 if skill_overlap >= 0.55 else 1 if skill_overlap >= 0.25 else 0
    primary_b = 1 if primary_match >= 0.5 else 0
    wage_b = 2 if wage_ratio >= 1.1 else 1 if wage_ratio >= 0.85 else 0
    near_b = 2 if near_score >= 0.7 else 1 if near_score >= 0.35 else 0
    trust_b = 1 if (verified >= 0.5 and fraud < 0.25) else 0
    fatigue_b = 1 if fatigue >= 0.33 else 0

    return (skill_b, primary_b, wage_b, near_b, trust_b, fatigue_b)
