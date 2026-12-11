from pathlib import Path

import numpy as np
import torch

from agents.double_dqn import DoubleDQNAgent
from agents.dqn import DQNAgent
from agents.replay_buffer import PrioritizedReplayBuffer
from env.karya_setu_env import KaryaSetuJobEnv
from env.state_encoder import FEATURE_DIM


def _populate_agent(agent, episodes: int = 20):
    env = KaryaSetuJobEnv(max_candidates=8, max_steps=4, seed=42)
    for _ in range(episodes):
        features, mask = env.reset()
        ep_r = 0.0
        done = False
        while not done:
            action = agent.select_action(features, mask, explore=True)
            (next_features, next_mask), reward, done, _ = env.step(action)
            agent.store_transition(features, mask, action, reward, next_features, next_mask, done)
            agent.train_step()
            features, mask = next_features, next_mask
            ep_r += reward
        agent.end_episode(ep_r)


def test_dqn_training_masking_and_checkpoint_roundtrip(tmp_path: Path):
    agent = DQNAgent(
        max_candidates=8,
        batch_size=16,
        buffer_capacity=500,
        target_update_freq=5,
        use_per=False,
        seed=42,
    )
    _populate_agent(agent, episodes=18)
    assert agent.train_steps > 0
    assert len(agent.losses) == agent.train_steps

    env = KaryaSetuJobEnv(max_candidates=8, max_steps=4, seed=99)
    features, mask = env.reset()
    scores = agent.score_all(features, mask)
    assert np.all(scores[~mask] <= -1e8)
    chosen = agent.select_action(features, mask, explore=False)
    assert bool(mask[chosen])

    ckpt_path = tmp_path / "dqn_test.pt"
    agent.save(ckpt_path)
    loaded = DQNAgent.load(ckpt_path, device="cpu")
    assert np.allclose(loaded.score_all(features, mask), scores, atol=1e-5)


def test_double_dqn_differs_from_standard_dqn_target_calculation():
    dqn = DQNAgent(max_candidates=4, batch_size=2, seed=42)
    ddqn = DoubleDQNAgent(max_candidates=4, batch_size=2, seed=42)
    ddqn.online_net.load_state_dict(dqn.online_net.state_dict())
    ddqn.target_net.load_state_dict(dqn.target_net.state_dict())

    next_features = torch.randn(2, 4, FEATURE_DIM)
    next_masks = torch.tensor([[True, True, False, False], [True, True, True, False]])

    # Perturb online_net vs target_net so argmax(online) != argmax(target)
    with torch.no_grad():
        for p in dqn.target_net.parameters():
            p.add_(0.25)
        ddqn.target_net.load_state_dict(dqn.target_net.state_dict())

    q_std = dqn._compute_next_q(next_features, next_masks)
    q_dbl = ddqn._compute_next_q(next_features, next_masks)
    # Standard DQN takes max over target network -> always >= evaluating target at online's argmax
    assert bool(torch.all(q_std >= q_dbl - 1e-6))


def test_prioritized_replay_updates_priorities_and_weights():
    per = PrioritizedReplayBuffer(capacity=32, max_candidates=4, feature_dim=FEATURE_DIM, seed=11)
    for i in range(20):
        f = np.full((4, FEATURE_DIM), i * 0.01, dtype=np.float32)
        m = np.array([True, True, False, False], dtype=bool)
        per.add(f, m, 0, float(i % 5), f, m, False)

    batch, indices, weights = per.sample(8)
    assert batch["features"].shape == (8, 4, FEATURE_DIM)
    assert weights.shape == (8,)
    assert float(np.max(weights)) == 1.0
    assert float(np.min(weights)) > 0.0

    per.update_priorities(indices, np.linspace(0.1, 10.0, 8))
    stats = per.stats()
    assert stats["type"] == "prioritized"
    assert stats["max_priority"] > 1.0

    agent = DoubleDQNAgent(
        max_candidates=4,
        batch_size=8,
        buffer_capacity=200,
        use_per=True,
        seed=42,
    )
    env = KaryaSetuJobEnv(max_candidates=4, max_steps=3, seed=42)
    for _ in range(15):
        f, m = env.reset()
        done = False
        while not done:
            a = agent.select_action(f, m, explore=True)
            (nf, nm), r, done, _ = env.step(a)
            agent.store_transition(f, m, a, r, nf, nm, done)
            agent.train_step()
            f, m = nf, nm
        agent.end_episode(0.0)
    assert agent.replay.stats()["type"] == "prioritized"
    assert agent.train_steps > 0
