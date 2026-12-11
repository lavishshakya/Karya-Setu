from __future__ import annotations

import torch

from .dqn import DQNAgent


class DoubleDQNAgent(DQNAgent):
    """
    Double DQN (Van Hasselt et al., 2016) extension keeping action selection and
    action evaluation decoupled to reduce Q-value overestimation bias:
      a*      = argmax_{a' in C'} Q_online(s', a')
      y_DDQN  = r + gamma * (1 - done) * Q_target(s', a*)
    Kept as a distinct class from DQNAgent so standard DQN vs Double DQN can be
    directly benchmarked side-by-side.
    """

    name = "double_dqn"

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.name = "double_dqn_per" if self.use_per else "double_dqn"

    def _compute_next_q(
        self,
        next_features_t: torch.Tensor,
        next_masks_t: torch.Tensor,
    ) -> torch.Tensor:
        with torch.no_grad():
            online_next_q = self.online_net(next_features_t).masked_fill(~next_masks_t, -1e9)
            best_actions = online_next_q.argmax(dim=1, keepdim=True)
            target_next_q = self.target_net(next_features_t).gather(1, best_actions).squeeze(1)
            has_valid = next_masks_t.any(dim=1)
            return torch.where(has_valid, target_next_q, torch.zeros_like(target_next_q))
