from __future__ import annotations

from typing import Dict, List, Optional, Tuple

import numpy as np


class ReplayBuffer:
    """Uniform circular Experience Replay buffer storing transition tuples."""

    def __init__(self, capacity: int, max_candidates: int, feature_dim: int, seed: int = 42) -> None:
        self.capacity = int(capacity)
        self.max_candidates = int(max_candidates)
        self.feature_dim = int(feature_dim)
        self.rng = np.random.default_rng(seed)

        self.features = np.zeros((capacity, max_candidates, feature_dim), dtype=np.float32)
        self.masks = np.zeros((capacity, max_candidates), dtype=bool)
        self.actions = np.zeros((capacity,), dtype=np.int64)
        self.rewards = np.zeros((capacity,), dtype=np.float32)
        self.next_features = np.zeros((capacity, max_candidates, feature_dim), dtype=np.float32)
        self.next_masks = np.zeros((capacity, max_candidates), dtype=bool)
        self.dones = np.zeros((capacity,), dtype=np.float32)

        self.pos = 0
        self.size = 0

    def add(
        self,
        features: np.ndarray,
        mask: np.ndarray,
        action: int,
        reward: float,
        next_features: np.ndarray,
        next_mask: np.ndarray,
        done: bool,
    ) -> None:
        idx = self.pos
        self.features[idx] = features
        self.masks[idx] = mask
        self.actions[idx] = int(action)
        self.rewards[idx] = float(reward)
        self.next_features[idx] = next_features
        self.next_masks[idx] = next_mask
        self.dones[idx] = 1.0 if done else 0.0

        self.pos = (self.pos + 1) % self.capacity
        self.size = min(self.capacity, self.size + 1)

    def sample(self, batch_size: int) -> Tuple[Dict[str, np.ndarray], Optional[np.ndarray], np.ndarray]:
        if self.size < batch_size:
            raise ValueError(f"Insufficient samples in buffer ({self.size} < {batch_size}).")
        indices = self.rng.integers(0, self.size, size=batch_size)
        batch = {
            "features": self.features[indices],
            "masks": self.masks[indices],
            "actions": self.actions[indices],
            "rewards": self.rewards[indices],
            "next_features": self.next_features[indices],
            "next_masks": self.next_masks[indices],
            "dones": self.dones[indices],
        }
        weights = np.ones((batch_size,), dtype=np.float32)
        return batch, indices, weights

    def update_priorities(self, indices: np.ndarray, td_errors: np.ndarray) -> None:
        # No-op for uniform replay
        return None

    def stats(self) -> Dict:
        return {
            "type": "uniform",
            "capacity": self.capacity,
            "size": self.size,
            "utilization": round(self.size / max(1, self.capacity), 4),
        }


class SumTree:
    """Binary SumTree for O(log N) prioritized sampling and priority updates."""

    def __init__(self, capacity: int) -> None:
        self.capacity = int(capacity)
        self.tree = np.zeros((2 * self.capacity,), dtype=np.float64)
        self.max_priority = 1.0

    def total(self) -> float:
        return float(self.tree[1])

    def update(self, data_idx: int, priority: float) -> None:
        p = max(1e-6, float(priority))
        self.max_priority = max(self.max_priority, p)
        tree_idx = data_idx + self.capacity
        delta = p - self.tree[tree_idx]
        self.tree[tree_idx] = p
        while tree_idx > 1:
            tree_idx //= 2
            self.tree[tree_idx] += delta

    def get(self, value: float) -> Tuple[int, float]:
        idx = 1
        while idx < self.capacity:
            left = 2 * idx
            right = left + 1
            if value <= self.tree[left] or self.tree[right] == 0.0:
                idx = left
            else:
                value -= self.tree[left]
                idx = right
        data_idx = idx - self.capacity
        return data_idx, float(self.tree[idx])


class PrioritizedReplayBuffer(ReplayBuffer):
    """
    Proportional Prioritized Experience Replay (Schaul et al., 2015):
      P(i) = p_i^alpha / sum_k p_k^alpha,  p_i = |delta_i| + eps
      w_i  = (N * P(i))^(-beta) / max_j w_j
    """

    def __init__(
        self,
        capacity: int,
        max_candidates: int,
        feature_dim: int,
        alpha: float = 0.6,
        beta_start: float = 0.4,
        beta_end: float = 1.0,
        beta_steps: int = 4000,
        eps_priority: float = 1e-3,
        seed: int = 42,
    ) -> None:
        super().__init__(capacity, max_candidates, feature_dim, seed=seed)
        self.alpha = float(alpha)
        self.beta_start = float(beta_start)
        self.beta_end = float(beta_end)
        self.beta_steps = max(1, int(beta_steps))
        self.eps_priority = float(eps_priority)
        self.tree = SumTree(capacity)
        self.sample_calls = 0
        self.last_mean_is_weight = 1.0
        self.priority_history: List[float] = []

    @property
    def beta(self) -> float:
        frac = min(1.0, self.sample_calls / self.beta_steps)
        return self.beta_start + frac * (self.beta_end - self.beta_start)

    def add(
        self,
        features: np.ndarray,
        mask: np.ndarray,
        action: int,
        reward: float,
        next_features: np.ndarray,
        next_mask: np.ndarray,
        done: bool,
    ) -> None:
        data_idx = self.pos
        super().add(features, mask, action, reward, next_features, next_mask, done)
        init_p = self.tree.max_priority
        self.tree.update(data_idx, init_p)

    def sample(self, batch_size: int) -> Tuple[Dict[str, np.ndarray], np.ndarray, np.ndarray]:
        if self.size < batch_size:
            raise ValueError(f"Insufficient samples in PER buffer ({self.size} < {batch_size}).")

        self.sample_calls += 1
        total_p = max(1e-8, self.tree.total())
        segment = total_p / batch_size

        indices = np.zeros((batch_size,), dtype=np.int64)
        priorities = np.zeros((batch_size,), dtype=np.float64)

        for i in range(batch_size):
            low = segment * i
            high = segment * (i + 1)
            val = float(self.rng.uniform(low, max(low + 1e-8, high)))
            data_idx, prio = self.tree.get(val)
            # Clamp just in case floating rounding touches empty tail before capacity fills
            data_idx = min(max(0, data_idx), self.size - 1)
            indices[i] = data_idx
            priorities[i] = max(1e-6, prio)

        probs = priorities / total_p
        weights = np.power(self.size * probs, -self.beta)
        max_w = max(1e-8, float(np.max(weights)))
        weights = (weights / max_w).astype(np.float32)

        self.last_mean_is_weight = float(np.mean(weights))
        self.priority_history.append(float(np.mean(priorities)))

        batch = {
            "features": self.features[indices],
            "masks": self.masks[indices],
            "actions": self.actions[indices],
            "rewards": self.rewards[indices],
            "next_features": self.next_features[indices],
            "next_masks": self.next_masks[indices],
            "dones": self.dones[indices],
        }
        return batch, indices, weights

    def update_priorities(self, indices: np.ndarray, td_errors: np.ndarray) -> None:
        for idx, err in zip(indices, td_errors):
            prio = (abs(float(err)) + self.eps_priority) ** self.alpha
            self.tree.update(int(idx), prio)

    def stats(self) -> Dict:
        active = self.tree.tree[self.capacity : self.capacity + self.size]
        return {
            "type": "prioritized",
            "capacity": self.capacity,
            "size": self.size,
            "utilization": round(self.size / max(1, self.capacity), 4),
            "alpha": self.alpha,
            "beta": round(self.beta, 4),
            "mean_priority": round(float(np.mean(active)) if len(active) else 0.0, 4),
            "max_priority": round(float(self.tree.max_priority), 4),
            "mean_is_weight": round(self.last_mean_is_weight, 4),
        }
