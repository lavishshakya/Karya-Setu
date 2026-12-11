from __future__ import annotations

from collections import defaultdict
from typing import Dict, List, Tuple

import numpy as np

from env.state_encoder import discretize_state_action


class TabularQLearningAgent:
    """
    Tabular Q-Learning implementation for academic demonstration & baseline comparison.
    Uses discretized state-action buckets s_j = discretize_state_action(phi(s, c_j))
    with Bellman Temporal Difference update:
      Q(s, a) <- Q(s, a) + alpha * [r + gamma * max_{a' in C'} Q(s', a') - Q(s, a)]
    """

    name = "q_learning"

    def __init__(
        self,
        learning_rate: float = 0.12,
        gamma: float = 0.90,
        epsilon_start: float = 1.0,
        epsilon_min: float = 0.05,
        epsilon_decay: float = 0.992,
        initial_q: float = 0.0,
        seed: int = 42,
    ) -> None:
        self.alpha = learning_rate
        self.gamma = gamma
        self.epsilon = epsilon_start
        self.epsilon_start = epsilon_start
        self.epsilon_min = epsilon_min
        self.epsilon_decay = epsilon_decay
        self.initial_q = initial_q
        self.rng = np.random.default_rng(seed)

        self.q_table: Dict[Tuple[int, ...], float] = defaultdict(lambda: self.initial_q)
        self.visit_counts: Dict[Tuple[int, ...], int] = defaultdict(int)
        self.update_steps: int = 0
        self.episode_rewards: List[float] = []
        self.td_errors: List[float] = []

    def get_q(self, feature_vec: np.ndarray) -> float:
        key = discretize_state_action(feature_vec)
        return float(self.q_table[key])

    def score_all(self, features: np.ndarray, mask: np.ndarray) -> np.ndarray:
        scores = np.full((len(mask),), -1e9, dtype=np.float32)
        for idx in range(len(mask)):
            if bool(mask[idx]):
                scores[idx] = self.get_q(features[idx])
        return scores

    def select_action(self, features: np.ndarray, mask: np.ndarray, explore: bool = True) -> int:
        valid = np.where(mask)[0]
        if len(valid) == 0:
            raise ValueError("No eligible candidate jobs available.")

        if explore and float(self.rng.random()) < self.epsilon:
            return int(self.rng.choice(valid))

        q_vals = np.array([self.get_q(features[idx]) for idx in valid], dtype=np.float64)
        max_q = np.max(q_vals)
        best_candidates = valid[np.isclose(q_vals, max_q)]
        return int(self.rng.choice(best_candidates))

    def update(
        self,
        features: np.ndarray,
        action_idx: int,
        reward: float,
        next_features: np.ndarray,
        next_mask: np.ndarray,
        done: bool,
    ) -> float:
        key = discretize_state_action(features[action_idx])
        current_q = float(self.q_table[key])

        if done or not np.any(next_mask):
            max_next_q = 0.0
        else:
            valid_next = np.where(next_mask)[0]
            max_next_q = max(self.get_q(next_features[idx]) for idx in valid_next)

        td_target = float(reward) + self.gamma * max_next_q
        td_error = td_target - current_q
        self.q_table[key] = current_q + self.alpha * td_error
        self.visit_counts[key] += 1
        self.update_steps += 1
        self.td_errors.append(abs(td_error))
        return float(abs(td_error))

    def end_episode(self, cumulative_reward: float) -> None:
        self.episode_rewards.append(float(cumulative_reward))
        self.epsilon = max(self.epsilon_min, self.epsilon * self.epsilon_decay)

    def summary(self) -> Dict:
        vals = list(self.q_table.values())
        return {
            "visited_states": len(self.q_table),
            "update_steps": self.update_steps,
            "epsilon": round(self.epsilon, 4),
            "mean_q": round(float(np.mean(vals)) if vals else 0.0, 4),
            "max_q": round(float(np.max(vals)) if vals else 0.0, 4),
        }

    def to_dict(self) -> Dict:
        return {
            "alpha": self.alpha,
            "gamma": self.gamma,
            "epsilon": self.epsilon,
            "epsilon_min": self.epsilon_min,
            "epsilon_decay": self.epsilon_decay,
            "initial_q": self.initial_q,
            "update_steps": self.update_steps,
            "q_table": {",".join(map(str, k)): float(v) for k, v in self.q_table.items()},
        }

    @classmethod
    def from_dict(cls, data: Dict) -> "TabularQLearningAgent":
        agent = cls(
            learning_rate=float(data["alpha"]),
            gamma=float(data["gamma"]),
            epsilon_start=float(data["epsilon"]),
            epsilon_min=float(data["epsilon_min"]),
            epsilon_decay=float(data["epsilon_decay"]),
            initial_q=float(data.get("initial_q", 0.0)),
        )
        agent.update_steps = int(data.get("update_steps", 0))
        for k_str, val in data.get("q_table", {}).items():
            key = tuple(int(x) for x in k_str.split(","))
            agent.q_table[key] = float(val)
        return agent
