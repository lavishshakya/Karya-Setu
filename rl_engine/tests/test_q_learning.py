import numpy as np

from agents.q_learning import TabularQLearningAgent
from env.karya_setu_env import KaryaSetuJobEnv


def test_q_learning_bellman_update_and_epsilon_decay():
    agent = TabularQLearningAgent(
        learning_rate=0.5,
        gamma=0.9,
        epsilon_start=1.0,
        epsilon_min=0.1,
        epsilon_decay=0.8,
        seed=123,
    )
    env = KaryaSetuJobEnv(max_candidates=6, max_steps=3, seed=123)
    features, mask = env.reset()
    action = agent.select_action(features, mask, explore=True)
    assert bool(mask[action])

    (next_features, next_mask), reward, done, _ = env.step(action)
    td_err = agent.update(features, action, reward, next_features, next_mask, done)
    assert td_err >= 0.0
    assert agent.update_steps == 1
    assert len(agent.q_table) >= 1

    prev_eps = agent.epsilon
    agent.end_episode(reward)
    assert agent.epsilon < prev_eps
    assert agent.epsilon >= agent.epsilon_min

    # Serialization round-trip
    payload = agent.to_dict()
    restored = TabularQLearningAgent.from_dict(payload)
    assert restored.update_steps == 1
    assert np.allclose(restored.score_all(features, mask), agent.score_all(features, mask))
