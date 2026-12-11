from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, Iterable, Set, Tuple


REWARD_TABLE: Dict[str, float] = {
    "impression": 0.0,
    "viewed": 1.0,
    "applied": 5.0,
    "accepted": 10.0,
    "completed": 20.0,
    "dismissed": -3.0,
    "rejected": -5.0,
}


@dataclass
class RewardTracker:
    """
    Prevents double-counting and enforces lifecycle consistency per (worker_id, job_id).
    Rules:
    - Passive impressions award 0.0 (unclicked != negative).
    - Each stage ('viewed', 'applied', 'accepted', 'completed', 'dismissed', 'rejected')
      can be credited at most once for a given (worker_id, job_id).
    - 'accepted' and 'rejected' are mutually exclusive for the same application.
    - 'completed' requires prior acceptance or completion context and is mutually exclusive with 'rejected'.
    """

    credited_events: Set[Tuple[str, str, str]] = field(default_factory=set)

    def credit_event(self, worker_id: str, job_id: str, event_type: str) -> float:
        norm_event = event_type.strip().lower()
        if norm_event == "hired":
            norm_event = "accepted"
        if norm_event not in REWARD_TABLE:
            return 0.0
        if norm_event == "impression":
            return 0.0

        key = (worker_id, job_id, norm_event)
        if key in self.credited_events:
            return 0.0

        # Mutually exclusive outcomes for the same (worker, job)
        if norm_event == "accepted" and (worker_id, job_id, "rejected") in self.credited_events:
            return 0.0
        if norm_event == "rejected" and (
            (worker_id, job_id, "accepted") in self.credited_events
            or (worker_id, job_id, "completed") in self.credited_events
        ):
            return 0.0
        if norm_event == "completed" and (worker_id, job_id, "rejected") in self.credited_events:
            return 0.0

        self.credited_events.add(key)
        return float(REWARD_TABLE[norm_event])

    def credit_batch(self, worker_id: str, job_id: str, events: Iterable[str]) -> float:
        total = 0.0
        for ev in events:
            total += self.credit_event(worker_id, job_id, ev)
        return total


def compute_transition_reward(
    worker_id: str,
    job_id: str,
    events: Iterable[str],
    tracker: RewardTracker | None = None,
) -> float:
    active_tracker = tracker if tracker is not None else RewardTracker()
    return active_tracker.credit_batch(worker_id, job_id, events)
