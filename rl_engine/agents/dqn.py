from __future__ import annotations

from pathlib import Path
from typing import Dict, List, Optional

import numpy as np
import torch
import torch.nn.functional as F

from env.state_encoder import FEATURE_DIM

from .networks import CandidateQNetwork
from .replay_buffer import PrioritizedReplayBuffer, ReplayBuffer


class DQNAgent:
    """
    Standard Deep Q-Network (DQN) with:
    - Online network Q_theta and separate Target network Q_{theta^-}
    - Periodic or soft target updates
    - Uniform Experience Replay or optional Prioritized Experience Replay (PER)
    - Masked epsilon-greedy exploration over dynamic eligible job candidates
    """

    name = "dqn"

    def __init__(
        self,
        feature_dim: int = FEATURE_DIM,
        max_candidates: int = 12,
        learning_rate: float = 1e-3,
        gamma: float = 0.90,
        batch_size: int = 64,
        buffer_capacity: int = 20000,
        epsilon_start: float = 1.0,
        epsilon_min: float = 0.05,
        epsilon_decay: float = 0.992,
        target_update_freq: int = 50,
        tau: float = 1.0,
        use_per: bool = False,
        per_alpha: float = 0.6,
        per_beta_start: float = 0.4,
        seed: int = 42,
        device: Optional[str] = None,
    ) -> None:
        self.feature_dim = feature_dim
        self.max_candidates = max_candidates
        self.learning_rate = learning_rate
        self.gamma = gamma
        self.batch_size = batch_size
        self.buffer_capacity = buffer_capacity
        self.epsilon = epsilon_start
        self.epsilon_start = epsilon_start
        self.epsilon_min = epsilon_min
        self.epsilon_decay = epsilon_decay
        self.target_update_freq = target_update_freq
        self.tau = tau
        self.use_per = use_per
        self.seed = seed

        torch.manual_seed(seed)
        self.rng = np.random.default_rng(seed)
        self.device = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))

        self.online_net = CandidateQNetwork(feature_dim=feature_dim).to(self.device)
        self.target_net = CandidateQNetwork(feature_dim=feature_dim).to(self.device)
        self.target_net.load_state_dict(self.online_net.state_dict())
        self.target_net.eval()

        self.optimizer = torch.optim.Adam(self.online_net.parameters(), lr=learning_rate)

        if use_per:
            self.name = "dqn_per"
            self.replay: ReplayBuffer = PrioritizedReplayBuffer(
                capacity=buffer_capacity,
                max_candidates=max_candidates,
                feature_dim=feature_dim,
                alpha=per_alpha,
                beta_start=per_beta_start,
                seed=seed,
            )
        else:
            self.replay = ReplayBuffer(
                capacity=buffer_capacity,
                max_candidates=max_candidates,
                feature_dim=feature_dim,
                seed=seed,
            )

        self.train_steps = 0
        self.losses: List[float] = []
        self.q_means: List[float] = []
        self.episode_rewards: List[float] = []

    @torch.no_grad()
    def score_all(self, features: np.ndarray, mask: np.ndarray) -> np.ndarray:
        self.online_net.eval()
        feat_t = torch.as_tensor(features, dtype=torch.float32, device=self.device)
        q_vals = self.online_net(feat_t).cpu().numpy()
        masked = np.full_like(q_vals, -1e9, dtype=np.float32)
        valid = np.asarray(mask, dtype=bool)
        masked[valid] = q_vals[valid]
        return masked

    def select_action(self, features: np.ndarray, mask: np.ndarray, explore: bool = True) -> int:
        valid = np.where(mask)[0]
        if len(valid) == 0:
            raise ValueError("No eligible candidate jobs available.")
        if explore and float(self.rng.random()) < self.epsilon:
            return int(self.rng.choice(valid))
        scores = self.score_all(features, mask)
        return int(valid[int(np.argmax(scores[valid]))])

    def store_transition(
        self,
        features: np.ndarray,
        mask: np.ndarray,
        action: int,
        reward: float,
        next_features: np.ndarray,
        next_mask: np.ndarray,
        done: bool,
    ) -> None:
        self.replay.add(features, mask, action, reward, next_features, next_mask, done)

    def _compute_next_q(
        self,
        next_features_t: torch.Tensor,
        next_masks_t: torch.Tensor,
    ) -> torch.Tensor:
        """Standard DQN target: max_{a'} Q_target(s', a')."""
        with torch.no_grad():
            next_q_all = self.target_net(next_features_t)
            next_q_masked = next_q_all.masked_fill(~next_masks_t, -1e9)
            has_valid = next_masks_t.any(dim=1)
            max_next_q = next_q_masked.max(dim=1).values
            max_next_q = torch.where(has_valid, max_next_q, torch.zeros_like(max_next_q))
        return max_next_q

    def train_step(self) -> Optional[float]:
        if self.replay.size < self.batch_size:
            return None

        batch, indices, weights = self.replay.sample(self.batch_size)
        features_t = torch.as_tensor(batch["features"], dtype=torch.float32, device=self.device)
        actions_t = torch.as_tensor(batch["actions"], dtype=torch.int64, device=self.device)
        rewards_t = torch.as_tensor(batch["rewards"], dtype=torch.float32, device=self.device)
        next_features_t = torch.as_tensor(batch["next_features"], dtype=torch.float32, device=self.device)
        next_masks_t = torch.as_tensor(batch["next_masks"], dtype=torch.bool, device=self.device)
        dones_t = torch.as_tensor(batch["dones"], dtype=torch.float32, device=self.device)
        weights_t = torch.as_tensor(weights, dtype=torch.float32, device=self.device)

        self.online_net.train()
        q_all = self.online_net(features_t)
        q_selected = q_all.gather(1, actions_t.unsqueeze(1)).squeeze(1)

        next_q = self._compute_next_q(next_features_t, next_masks_t)
        targets = rewards_t + self.gamma * (1.0 - dones_t) * next_q

        td_errors = (targets - q_selected).detach()
        elementwise_loss = F.smooth_l1_loss(q_selected, targets, reduction="none")
        loss = (weights_t * elementwise_loss).mean()

        self.optimizer.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(self.online_net.parameters(), max_norm=5.0)
        self.optimizer.step()

        if indices is not None:
            self.replay.update_priorities(indices, td_errors.abs().cpu().numpy())

        self.train_steps += 1
        loss_val = float(loss.item())
        self.losses.append(loss_val)
        self.q_means.append(float(q_selected.detach().mean().item()))

        if self.tau < 1.0:
            for p_tgt, p_src in zip(self.target_net.parameters(), self.online_net.parameters()):
                p_tgt.data.copy_(self.tau * p_src.data + (1.0 - self.tau) * p_tgt.data)
        elif self.train_steps % self.target_update_freq == 0:
            self.target_net.load_state_dict(self.online_net.state_dict())

        return loss_val

    def end_episode(self, cumulative_reward: float) -> None:
        self.episode_rewards.append(float(cumulative_reward))
        self.epsilon = max(self.epsilon_min, self.epsilon * self.epsilon_decay)

    def sync_target_network(self) -> None:
        self.target_net.load_state_dict(self.online_net.state_dict())

    def save(self, path: str | Path) -> None:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        torch.save(
            {
                "agent_type": self.name,
                "feature_dim": self.feature_dim,
                "max_candidates": self.max_candidates,
                "gamma": self.gamma,
                "learning_rate": self.learning_rate,
                "epsilon": self.epsilon,
                "use_per": self.use_per,
                "train_steps": self.train_steps,
                "online_state_dict": self.online_net.state_dict(),
                "target_state_dict": self.target_net.state_dict(),
            },
            path,
        )

    @classmethod
    def load(cls, path: str | Path, device: Optional[str] = None) -> "DQNAgent":
        ckpt = torch.load(path, map_location=device or "cpu", weights_only=True)
        agent = cls(
            feature_dim=int(ckpt["feature_dim"]),
            max_candidates=int(ckpt["max_candidates"]),
            learning_rate=float(ckpt["learning_rate"]),
            gamma=float(ckpt["gamma"]),
            epsilon_start=float(ckpt["epsilon"]),
            use_per=bool(ckpt.get("use_per", False)),
            device=device,
        )
        agent.online_net.load_state_dict(ckpt["online_state_dict"])
        agent.target_net.load_state_dict(ckpt["target_state_dict"])
        agent.train_steps = int(ckpt.get("train_steps", 0))
        return agent
