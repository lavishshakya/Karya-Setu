from __future__ import annotations

from typing import Dict, List, Optional, Tuple

import numpy as np

from env.state_encoder import FEATURE_DIM


class RuleBasedAgent:
    """
    Mirrors backend/src/services/jobIntelligence.js scoreJobForWorker weights:
      0.30 * skill_fit + 0.20 * primary_match + 0.20 * near_score
      + 0.15 * pay_score + 0.10 * pref_score + 0.05 * trust_score
    """

    name = "rule_based"

    def score_all(self, features: np.ndarray, mask: np.ndarray) -> np.ndarray:
        scores = np.full((len(mask),), -1e9, dtype=np.float32)
        for idx in range(len(mask)):
            if not bool(mask[idx]):
                continue
            f = features[idx]
            skill_fit = float(f[0])
            primary = float(f[1])
            near_score = float(f[6])
            wage_ratio = float(f[3]) * 2.0
            pay_score = min(1.0, max(0.0, 0.55 + (wage_ratio - 1.0) * 0.8))
            pref_score = 0.5 * float(f[2]) + 0.5 * float(f[8])
            trust_score = max(
                0.0,
                (1.0 if f[9] >= 0.5 else 0.3) - (0.35 if f[11] >= 0.4 else 0.0),
            )
            score = (
                0.30 * skill_fit
                + 0.20 * primary
                + 0.20 * near_score
                + 0.15 * pay_score
                + 0.10 * pref_score
                + 0.05 * trust_score
            )
            scores[idx] = score
        return scores

    def select_action(self, features: np.ndarray, mask: np.ndarray, explore: bool = False) -> int:
        scores = self.score_all(features, mask)
        valid = np.where(mask)[0]
        if len(valid) == 0:
            raise ValueError("No eligible candidate jobs available.")
        best_valid = valid[int(np.argmax(scores[valid]))]
        return int(best_valid)


class ContextualBanditAgent:
    """
    LinUCB Contextual Bandit baseline (gamma = 0 single-step expected reward).
    Maintains Ridge-regularized inverse covariance A^{-1} and reward vector b
    over state-action feature vectors phi(s, c_j), selecting:
      argmax_j (theta^T x_j + alpha * sqrt(x_j^T A^{-1} x_j))
    Explicitly assumes non-sequential one-step reward without Bellman bootstrapping.
    """

    name = "contextual_bandit"

    def __init__(
        self,
        feature_dim: int = FEATURE_DIM,
        alpha: float = 0.65,
        l2_reg: float = 1.0,
        seed: int = 42,
    ) -> None:
        self.feature_dim = feature_dim
        self.alpha = alpha
        self.l2_reg = l2_reg
        self.rng = np.random.default_rng(seed)
        self.A = np.eye(feature_dim, dtype=np.float64) * l2_reg
        self.b = np.zeros((feature_dim,), dtype=np.float64)
        self.updates = 0

    def _theta_and_inv(self) -> Tuple[np.ndarray, np.ndarray]:
        A_inv = np.linalg.inv(self.A)
        theta = A_inv @ self.b
        return theta, A_inv

    def score_all(self, features: np.ndarray, mask: np.ndarray, explore: bool = False) -> np.ndarray:
        theta, A_inv = self._theta_and_inv()
        scores = np.full((len(mask),), -1e9, dtype=np.float32)
        alpha = self.alpha if explore else 0.0
        for idx in range(len(mask)):
            if not bool(mask[idx]):
                continue
            x = features[idx].astype(np.float64)
            mean_est = float(theta @ x)
            ucb = alpha * float(np.sqrt(max(0.0, float(x @ A_inv @ x))))
            scores[idx] = mean_est + ucb
        return scores

    def select_action(self, features: np.ndarray, mask: np.ndarray, explore: bool = True) -> int:
        valid = np.where(mask)[0]
        if len(valid) == 0:
            raise ValueError("No eligible candidate jobs available.")
        scores = self.score_all(features, mask, explore=explore)
        return int(valid[int(np.argmax(scores[valid]))])

    def update(self, features: np.ndarray, action_idx: int, reward: float) -> float:
        x = features[action_idx].astype(np.float64)
        pred_before = float(self._theta_and_inv()[0] @ x)
        self.A += np.outer(x, x)
        self.b += float(reward) * x
        self.updates += 1
        return abs(float(reward) - pred_before)

    def to_dict(self) -> Dict:
        return {
            "feature_dim": self.feature_dim,
            "alpha": self.alpha,
            "l2_reg": self.l2_reg,
            "A": self.A.tolist(),
            "b": self.b.tolist(),
            "updates": self.updates,
        }

    @classmethod
    def from_dict(cls, data: Dict) -> "ContextualBanditAgent":
        agent = cls(
            feature_dim=int(data["feature_dim"]),
            alpha=float(data["alpha"]),
            l2_reg=float(data["l2_reg"]),
        )
        agent.A = np.array(data["A"], dtype=np.float64)
        agent.b = np.array(data["b"], dtype=np.float64)
        agent.updates = int(data.get("updates", 0))
        return agent
