from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set


JOB_CATEGORIES = [
    "Mason",
    "Electrician",
    "Plumber",
    "Carpenter",
    "Painter",
    "Helper",
    "Driver",
    "Welder",
    "Cleaner",
    "Cook",
    "Security",
    "Tailor",
    "Mechanic",
    "Gardner",
    "Other",
]


@dataclass
class WorkerContext:
    worker_id: str
    primary_skill: str
    skills: List[str] = field(default_factory=list)
    experience: float = 0.0
    expected_wage: float = 600.0
    shift_pref: str = "flexible"  # 'day' | 'night' | 'flexible'
    radius_km: float = 15.0
    lat: float = 26.9124
    lng: float = 75.7873
    rating: float = 4.5
    jobs_done: int = 0
    preferred_categories: List[str] = field(default_factory=list)
    hist_accept_rate: float = 0.5
    hist_completion_rate: float = 0.5
    category_affinity: Dict[str, float] = field(default_factory=dict)


@dataclass
class JobCandidate:
    job_id: str
    title: str
    category: str
    job_type: str = "daily"  # 'daily' | 'contract' | 'monthly' | 'seasonal'
    skills: List[str] = field(default_factory=list)
    experience_years: float = 0.0
    wage: float = 600.0
    shift: str = "day"
    lat: float = 26.9124
    lng: float = 75.7873
    employer_verified: bool = True
    employer_rating: float = 4.5
    workers_needed: int = 1
    hired: int = 0
    status: str = "active"  # 'active' | 'draft' | 'closed'
    fraud_level: str = "low"  # 'low' | 'medium' | 'high'
    urgent: bool = False
    distance_km: Optional[float] = None


@dataclass
class SessionContext:
    step_index: int = 0
    max_steps: int = 5
    applied_job_ids: Set[str] = field(default_factory=set)
    viewed_job_ids: Set[str] = field(default_factory=set)
    dismissed_job_ids: Set[str] = field(default_factory=set)
    category_dismissals: Dict[str, int] = field(default_factory=dict)
    category_positive: Dict[str, int] = field(default_factory=dict)
    cumulative_reward: float = 0.0

    def clone(self) -> "SessionContext":
        return SessionContext(
            step_index=self.step_index,
            max_steps=self.max_steps,
            applied_job_ids=set(self.applied_job_ids),
            viewed_job_ids=set(self.viewed_job_ids),
            dismissed_job_ids=set(self.dismissed_job_ids),
            category_dismissals=dict(self.category_dismissals),
            category_positive=dict(self.category_positive),
            cumulative_reward=self.cumulative_reward,
        )


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    earth_radius_km = 6371.0
    d_lat = math.radians(lat2 - lat1)
    d_lng = math.radians(lng2 - lng1)
    a = (
        math.sin(d_lat / 2.0) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(d_lng / 2.0) ** 2
    )
    return 2.0 * earth_radius_km * math.asin(min(1.0, math.sqrt(a)))


def is_job_eligible(
    job: JobCandidate,
    applied_job_ids: Optional[Set[str]] = None,
    dismissed_job_ids: Optional[Set[str]] = None,
) -> bool:
    """Hard eligibility rules matching Node backend business constraints."""
    if job.status != "active":
        return False
    if job.fraud_level == "high":
        return False
    if job.hired >= max(1, job.workers_needed):
        return False
    if applied_job_ids and job.job_id in applied_job_ids:
        return False
    if dismissed_job_ids and job.job_id in dismissed_job_ids:
        return False
    return True
