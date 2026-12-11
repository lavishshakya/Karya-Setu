from __future__ import annotations

import torch
import torch.nn as nn

from env.state_encoder import FEATURE_DIM


class CandidateQNetwork(nn.Module):
    """
    Deep Q-Network scoring (state, candidate job) pairs phi(s_t, c_j) -> Q(s_t, c_j).
    Applying a shared scoring head over candidate features handles variable candidate
    pool sizes dynamically and respects candidate action masks cleanly.
    """

    def __init__(self, feature_dim: int = FEATURE_DIM, hidden_dims: tuple[int, ...] = (128, 64)) -> None:
        super().__init__()
        layers: list[nn.Module] = []
        in_dim = feature_dim
        for h in hidden_dims:
            layers.append(nn.Linear(in_dim, h))
            layers.append(nn.ReLU())
            in_dim = h
        layers.append(nn.Linear(in_dim, 1))
        self.net = nn.Sequential(*layers)

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        """
        Args:
            features: Tensor of shape (M, D) or (B, M, D)
        Returns:
            q_values: Tensor of shape (M,) or (B, M)
        """
        out = self.net(features).squeeze(-1)
        return out
