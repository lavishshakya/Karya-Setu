from __future__ import annotations

from typing import Dict, List, Optional, Tuple

import numpy as np

from .reward import RewardTracker
from .schema import JobCandidate, SessionContext, WorkerContext
from .simulator import SimulatedMarketplace
from .state_encoder import FEATURE_DIM, encode_candidate_set


class KaryaSetuJobEnv:
    """
    Sequential MDP Environment for Karya-Setu Job Recommendation.
    - State s_t: Encoded candidate matrix Phi(s_t, C_t) of shape (M, FEATURE_DIM) and validity mask (M,)
    - Action a_t: Candidate slot index in {0, ..., M - 1} constrained to mask[a_t] == True
    - Reward r_t: Deduplicated outcome signal (+1 viewed, +5 applied, +10 accepted, +20 completed,
                  -3 dismissed, -5 rejected; 0 for passive impression)
    - Transition P(s_{t+1} | s_t, a_t): Removes selected/applied/dismissed job from eligible pool,
                  updates sequential category affinity/fatigue & step index, checks horizon termination.
    """

    def __init__(
        self,
        max_candidates: int = 12,
        max_steps: int = 5,
        seed: int = 42,
    ) -> None:
        self.max_candidates = max_candidates
        self.max_steps = max_steps
        self.simulator = SimulatedMarketplace(seed=seed)
        self.worker: Optional[WorkerContext] = None
        self.candidates: List[JobCandidate] = []
        self.session: SessionContext = SessionContext(max_steps=max_steps)
        self.reward_tracker: RewardTracker = RewardTracker()
        self.done: bool = False
        self._episode_counter: int = 0

    def reset(
        self,
        worker: Optional[WorkerContext] = None,
        candidates: Optional[List[JobCandidate]] = None,
    ) -> Tuple[np.ndarray, np.ndarray]:
        self._episode_counter += 1
        self.worker = worker or self.simulator.sample_worker(self._episode_counter)
        if candidates is not None:
            self.candidates = list(candidates[: self.max_candidates])
        else:
            self.candidates = self.simulator.sample_candidate_pool(
                self.worker,
                pool_size=self.max_candidates,
                start_job_idx=self._episode_counter * self.max_candidates,
            )

        self.session = SessionContext(step_index=0, max_steps=self.max_steps)
        self.reward_tracker = RewardTracker()
        self.done = False
        return self.observe()

    def observe(self) -> Tuple[np.ndarray, np.ndarray]:
        assert self.worker is not None, "Call reset() before observe()"
        features, mask = encode_candidate_set(
            self.worker,
            self.candidates,
            self.session,
            max_candidates=self.max_candidates,
        )
        return features, mask

    def step(self, action_idx: int) -> Tuple[Tuple[np.ndarray, np.ndarray], float, bool, Dict]:
        assert self.worker is not None, "Call reset() before step()"
        if self.done:
            raise RuntimeError("Episode has already terminated; call reset().")

        _, mask = self.observe()
        if action_idx < 0 or action_idx >= len(self.candidates) or not bool(mask[action_idx]):
            raise ValueError(f"Invalid or masked action index: {action_idx}")

        chosen_job = self.candidates[action_idx]
        events = self.simulator.simulate_worker_response(self.worker, chosen_job, self.session)
        reward = self.reward_tracker.credit_batch(self.worker.worker_id, chosen_job.job_id, events)

        # Update MDP sequential session state
        if "viewed" in events:
            self.session.viewed_job_ids.add(chosen_job.job_id)
            self.session.category_positive[chosen_job.category] = (
                self.session.category_positive.get(chosen_job.category, 0) + 1
            )
        if "applied" in events:
            self.session.applied_job_ids.add(chosen_job.job_id)
        if "dismissed" in events or "rejected" in events:
            self.session.dismissed_job_ids.add(chosen_job.job_id)
            self.session.category_dismissals[chosen_job.category] = (
                self.session.category_dismissals.get(chosen_job.category, 0) + 1
            )
        # Never show the exact same recommended item twice in the same session
        self.session.dismissed_job_ids.add(chosen_job.job_id)

        self.session.step_index += 1
        self.session.cumulative_reward += reward

        next_features, next_mask = self.observe()
        has_more_eligible = bool(np.any(next_mask))
        self.done = (self.session.step_index >= self.max_steps) or (not has_more_eligible)

        info = {
            "job_id": chosen_job.job_id,
            "category": chosen_job.category,
            "events": events,
            "viewed": "viewed" in events,
            "applied": "applied" in events,
            "accepted": "accepted" in events,
            "completed": "completed" in events,
            "dismissed": "dismissed" in events,
            "rejected": "rejected" in events,
            "step": self.session.step_index,
            "feature_dim": FEATURE_DIM,
        }
        return (next_features, next_mask), reward, self.done, info
