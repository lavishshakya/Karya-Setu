from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

import numpy as np

from .schema import JOB_CATEGORIES, JobCandidate, SessionContext, WorkerContext, haversine_km


CATEGORY_SKILLS: Dict[str, List[str]] = {
    "Mason": ["brickwork", "plastering", "tile work", "cement mixing", "foundation"],
    "Electrician": ["wiring", "panel repair", "lighting", "switchboard", "inverter"],
    "Plumber": ["pipe fitting", "leak repair", "sanitary", "tap install", "drainage"],
    "Carpenter": ["furniture", "shuttering", "wood polish", "door frame", "cabinet"],
    "Painter": ["interior paint", "exterior coat", "putty", "primer", "texture"],
    "Helper": ["loading", "site cleanup", "material carry", "assist mason", "digging"],
    "Driver": ["delivery van", "tractor", "two wheeler", "navigation", "loading"],
    "Welder": ["arc welding", "gas cutting", "grill work", "fabrication", "grinding"],
    "Cleaner": ["housekeeping", "sanitization", "sweeping", "waste sort", "glass clean"],
    "Cook": ["catering", "bulk cooking", "kitchen prep", "hygiene", "chapati"],
    "Security": ["night patrol", "gate log", "cctv watch", "visitor check", "fire safety"],
    "Tailor": ["stitching", "alteration", "overlock", "cutting", "measurement"],
    "Mechanic": ["two wheeler", "diesel engine", "tire repair", "servicing", "brake check"],
    "Gardner": ["pruning", "watering", "lawn care", "planting", "soil prep"],
    "Other": ["general labor", "packing", "errands", "sorting", "warehouse"],
}


def _sigmoid(x: float) -> float:
    x = max(-20.0, min(20.0, x))
    return 1.0 / (1.0 + math.exp(-x))


@dataclass
class SimulatedEpisodeData:
    worker: WorkerContext
    candidates: List[JobCandidate]
    split: str  # 'train' | 'val' | 'test'
    timestamp_order: int


class SimulatedMarketplace:
    """
    Reproducible synthetic Karya-Setu marketplace simulator for offline RL training
    and ablation studies when historical production volume is small.
    Clearly labeled as simulated data; never presented as production worker outcomes.
    """

    def __init__(self, seed: int = 42, include_ineligible_rate: float = 0.12) -> None:
        self.rng = np.random.default_rng(seed)
        self.include_ineligible_rate = include_ineligible_rate
        # Region center (Jaipur cluster)
        self.center_lat = 26.9124
        self.center_lng = 75.7873

    def sample_worker(self, idx: int) -> WorkerContext:
        primary = str(self.rng.choice(JOB_CATEGORIES[:11]))
        pool = CATEGORY_SKILLS[primary]
        num_skills = int(self.rng.integers(2, min(5, len(pool)) + 1))
        skills = [str(s) for s in self.rng.choice(pool, size=num_skills, replace=False)]
        # Add 0-1 cross-skill (like Helper / Painter)
        if self.rng.random() < 0.35:
            sec = str(self.rng.choice(CATEGORY_SKILLS["Helper"]))
            if sec not in skills:
                skills.append(sec)

        exp = float(np.round(self.rng.uniform(0.5, 10.0), 1))
        expected_wage = float(int(self.rng.integers(450, 950) // 25 * 25))
        shift_pref = str(self.rng.choice(["day", "night", "flexible"], p=[0.45, 0.15, 0.40]))
        radius_km = float(self.rng.choice([8.0, 12.0, 18.0, 25.0]))
        lat = self.center_lat + float(self.rng.normal(0.0, 0.045))
        lng = self.center_lng + float(self.rng.normal(0.0, 0.045))
        rating = float(np.round(self.rng.uniform(3.7, 5.0), 2))
        jobs_done = int(self.rng.integers(0, 35))

        affinity: Dict[str, float] = {}
        for cat in JOB_CATEGORIES:
            if cat == primary:
                affinity[cat] = float(self.rng.uniform(0.68, 0.92))
            else:
                affinity[cat] = float(self.rng.uniform(0.25, 0.62))

        return WorkerContext(
            worker_id=f"sim-w-{idx}",
            primary_skill=primary,
            skills=skills,
            experience=exp,
            expected_wage=expected_wage,
            shift_pref=shift_pref,
            radius_km=radius_km,
            lat=lat,
            lng=lng,
            rating=rating,
            jobs_done=jobs_done,
            preferred_categories=[primary],
            hist_accept_rate=float(np.round(self.rng.uniform(0.35, 0.85), 2)),
            hist_completion_rate=float(np.round(self.rng.uniform(0.55, 0.96), 2)),
            category_affinity=affinity,
        )

    def sample_job(self, worker: WorkerContext, job_idx: int, force_eligible: bool = False) -> JobCandidate:
        # Mix of near-matching jobs (~40%) and diverse market jobs (~60%)
        if self.rng.random() < 0.40:
            category = worker.primary_skill
        else:
            category = str(self.rng.choice(JOB_CATEGORIES[:12]))

        pool = CATEGORY_SKILLS.get(category, CATEGORY_SKILLS["Other"])
        k = int(self.rng.integers(2, min(4, len(pool)) + 1))
        skills = [str(s) for s in self.rng.choice(pool, size=k, replace=False)]

        job_type = str(self.rng.choice(["daily", "contract", "monthly", "seasonal"], p=[0.50, 0.25, 0.15, 0.10]))
        exp_req = float(int(self.rng.integers(0, 6)))
        wage = float(int(self.rng.integers(380, 1150) // 25 * 25))
        shift = str(self.rng.choice(["day", "night", "flexible"], p=[0.65, 0.15, 0.20]))

        lat = self.center_lat + float(self.rng.normal(0.0, 0.065))
        lng = self.center_lng + float(self.rng.normal(0.0, 0.065))
        employer_verified = bool(self.rng.random() < 0.78)
        employer_rating = float(np.round(self.rng.uniform(3.4, 5.0), 2))
        workers_needed = int(self.rng.integers(1, 6))
        hired = int(self.rng.integers(0, workers_needed))
        urgent = bool(self.rng.random() < 0.25)

        status = "active"
        fraud_level = "low" if self.rng.random() < 0.88 else "medium"
        if not force_eligible and self.rng.random() < self.include_ineligible_rate:
            mode = self.rng.choice(["closed", "full", "high_fraud"])
            if mode == "closed":
                status = "closed"
            elif mode == "full":
                hired = workers_needed
            else:
                fraud_level = "high"

        return JobCandidate(
            job_id=f"sim-j-{job_idx}",
            title=f"{category} Work ({job_type.title()})",
            category=category,
            job_type=job_type,
            skills=skills,
            experience_years=exp_req,
            wage=wage,
            shift=shift,
            lat=lat,
            lng=lng,
            employer_verified=employer_verified,
            employer_rating=employer_rating,
            workers_needed=workers_needed,
            hired=hired,
            status=status,
            fraud_level=fraud_level,
            urgent=urgent,
        )

    def sample_candidate_pool(self, worker: WorkerContext, pool_size: int = 12, start_job_idx: int = 0) -> List[JobCandidate]:
        # Guarantee at least 3 eligible jobs so episodes never become completely vacuous
        jobs: List[JobCandidate] = []
        for i in range(pool_size):
            jobs.append(self.sample_job(worker, start_job_idx + i, force_eligible=(i < 4)))
        self.rng.shuffle(jobs)
        return jobs

    def simulate_worker_response(
        self,
        worker: WorkerContext,
        job: JobCandidate,
        session: SessionContext,
    ) -> List[str]:
        """
        Independent latent marketplace behavior model producing interaction events.
        Returns a chronological list of events for one selected recommendation.
        """
        dist_km = haversine_km(worker.lat, worker.lng, job.lat, job.lng)
        w_skills = {s.lower() for s in worker.skills} | {worker.primary_skill.lower()}
        j_skills = {s.lower() for s in job.skills}
        overlap = len(w_skills & j_skills) / max(1, len(j_skills)) if j_skills else 0.5
        primary_hit = 1.0 if worker.primary_skill.lower() == job.category.lower() else 0.0

        wage_delta = (job.wage - worker.expected_wage) / max(100.0, worker.expected_wage)
        dist_penalty = max(0.0, dist_km - worker.radius_km) / max(5.0, worker.radius_km)
        shift_ok = 1.0 if (worker.shift_pref == "flexible" or job.shift == "flexible" or worker.shift_pref == job.shift) else 0.0
        exp_gap = max(0.0, job.experience_years - worker.experience)
        fatigue = session.category_dismissals.get(job.category, 0)
        cat_aff = worker.category_affinity.get(job.category, 0.45)

        utility = (
            -1.15
            + 1.65 * primary_hit
            + 1.35 * overlap
            + 1.10 * max(-0.8, min(0.8, wage_delta))
            - 1.45 * dist_penalty
            + 0.45 * shift_ok
            + 0.35 * (1.0 if job.employer_verified else -0.6)
            - 0.40 * exp_gap
            + 0.55 * (cat_aff - 0.5)
            - 0.65 * fatigue
            + (0.20 if job.urgent and wage_delta >= 0 else 0.0)
            + (-0.75 if job.fraud_level == "medium" else 0.0)
        )

        p_view = _sigmoid(utility + 0.65)
        events: List[str] = ["impression"]

        if self.rng.random() > p_view:
            # Worker ignored or explicitly dismissed if irrelevant/fatigued
            p_dismiss = _sigmoid(-utility - 0.9 + 0.4 * fatigue)
            if self.rng.random() < p_dismiss:
                events.append("dismissed")
            return events

        events.append("viewed")
        p_apply = _sigmoid(utility - 0.15)
        if self.rng.random() > p_apply:
            if fatigue >= 1 and self.rng.random() < 0.35:
                events.append("dismissed")
            return events

        events.append("applied")

        # Employer acceptance depends on worker qualification + reliability
        emp_score = (
            -0.35
            + 1.45 * primary_hit
            + 1.25 * overlap
            - 0.65 * exp_gap
            + 0.85 * ((worker.rating - 3.5) / 1.5)
            + 0.65 * (worker.hist_accept_rate - 0.5)
        )
        p_accept = _sigmoid(emp_score)
        if self.rng.random() < p_accept:
            events.append("accepted")
            # Job completion probability once hired
            p_complete = _sigmoid(
                0.70
                + 0.85 * (worker.hist_completion_rate - 0.5)
                + 0.45 * max(-0.5, min(0.5, wage_delta))
                - 0.45 * dist_penalty
                + (0.35 if job.employer_verified else -0.4)
            )
            if self.rng.random() < p_complete:
                events.append("completed")
        else:
            events.append("rejected")

        return events


def generate_chronological_splits(
    seed: int = 42,
    train_episodes: int = 450,
    val_episodes: int = 100,
    test_episodes: int = 150,
    pool_size: int = 12,
) -> Dict[str, List[SimulatedEpisodeData]]:
    """
    Generate non-overlapping chronological datasets:
    train (earliest) -> val -> test (latest), preventing worker & episode leakage.
    """
    sim = SimulatedMarketplace(seed=seed)
    total = train_episodes + val_episodes + test_episodes
    splits: Dict[str, List[SimulatedEpisodeData]] = {"train": [], "val": [], "test": []}

    job_counter = 0
    for i in range(total):
        worker = sim.sample_worker(i)
        candidates = sim.sample_candidate_pool(worker, pool_size=pool_size, start_job_idx=job_counter)
        job_counter += pool_size

        if i < train_episodes:
            split = "train"
        elif i < train_episodes + val_episodes:
            split = "val"
        else:
            split = "test"

        splits[split].append(
            SimulatedEpisodeData(
                worker=worker,
                candidates=candidates,
                split=split,
                timestamp_order=i,
            )
        )

    return splits
