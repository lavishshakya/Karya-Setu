from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List

import numpy as np

from agents.baselines import ContextualBanditAgent, RuleBasedAgent
from agents.double_dqn import DoubleDQNAgent
from agents.dqn import DQNAgent
from agents.q_learning import TabularQLearningAgent
from env.karya_setu_env import KaryaSetuJobEnv
from env.simulator import SimulatedEpisodeData, generate_chronological_splits


ARTIFACTS_DIR = Path(__file__).resolve().parent / "artifacts"
CHECKPOINTS_DIR = ARTIFACTS_DIR / "checkpoints"
REPORTS_DIR = ARTIFACTS_DIR / "reports"


def _rolling_bin(values: List[float], bin_size: int = 15) -> List[Dict[str, float]]:
    if not values:
        return []
    bins: List[Dict[str, float]] = []
    for start in range(0, len(values), bin_size):
        chunk = values[start : start + bin_size]
        bins.append(
            {
                "episode": min(len(values), start + len(chunk)),
                "value": round(float(np.mean(chunk)), 4),
            }
        )
    return bins


def train_all_agents(
    seed: int = 42,
    train_episodes: int = 450,
    val_episodes: int = 100,
    test_episodes: int = 150,
    max_candidates: int = 12,
    max_steps: int = 5,
    checkpoint_dir: Path = CHECKPOINTS_DIR,
) -> Dict:
    checkpoint_dir.mkdir(parents=True, exist_ok=True)
    splits = generate_chronological_splits(
        seed=seed,
        train_episodes=train_episodes,
        val_episodes=val_episodes,
        test_episodes=test_episodes,
        pool_size=max_candidates,
    )
    train_data: List[SimulatedEpisodeData] = splits["train"]

    bandit = ContextualBanditAgent(alpha=0.65, l2_reg=1.0, seed=seed)
    q_agent = TabularQLearningAgent(
        learning_rate=0.14,
        gamma=0.90,
        epsilon_start=1.0,
        epsilon_min=0.05,
        epsilon_decay=0.991,
        seed=seed,
    )
    dqn = DQNAgent(
        max_candidates=max_candidates,
        learning_rate=1e-3,
        gamma=0.90,
        batch_size=64,
        buffer_capacity=12000,
        epsilon_start=1.0,
        epsilon_min=0.05,
        epsilon_decay=0.991,
        target_update_freq=40,
        use_per=False,
        seed=seed,
    )
    ddqn = DoubleDQNAgent(
        max_candidates=max_candidates,
        learning_rate=1e-3,
        gamma=0.90,
        batch_size=64,
        buffer_capacity=12000,
        epsilon_start=1.0,
        epsilon_min=0.05,
        epsilon_decay=0.991,
        target_update_freq=40,
        use_per=False,
        seed=seed,
    )
    dqn_per = DQNAgent(
        max_candidates=max_candidates,
        learning_rate=1e-3,
        gamma=0.90,
        batch_size=64,
        buffer_capacity=12000,
        epsilon_start=1.0,
        epsilon_min=0.05,
        epsilon_decay=0.991,
        target_update_freq=40,
        use_per=True,
        per_alpha=0.6,
        per_beta_start=0.4,
        seed=seed,
    )

    training_traces: Dict[str, Dict] = {}

    # 1. Contextual Bandit baseline (single-step updates on same chronological train data)
    cb_env = KaryaSetuJobEnv(max_candidates=max_candidates, max_steps=max_steps, seed=seed + 1)
    cb_rewards: List[float] = []
    cb_losses: List[float] = []
    for ep in train_data:
        features, mask = cb_env.reset(worker=ep.worker, candidates=ep.candidates)
        ep_r = 0.0
        done = False
        while not done:
            action = bandit.select_action(features, mask, explore=True)
            (next_features, next_mask), reward, done, _ = cb_env.step(action)
            err = bandit.update(features, action, reward)
            cb_losses.append(err)
            features, mask = next_features, next_mask
            ep_r += reward
        cb_rewards.append(ep_r)
    training_traces["contextual_bandit"] = {
        "episode_rewards": cb_rewards,
        "reward_curve": _rolling_bin(cb_rewards),
        "loss_curve": _rolling_bin(cb_losses, bin_size=40),
        "epsilon_curve": [],
    }

    # 2. Tabular Q-Learning
    ql_env = KaryaSetuJobEnv(max_candidates=max_candidates, max_steps=max_steps, seed=seed + 2)
    ql_eps_trace: List[float] = []
    for ep in train_data:
        features, mask = ql_env.reset(worker=ep.worker, candidates=ep.candidates)
        ep_r = 0.0
        done = False
        while not done:
            action = q_agent.select_action(features, mask, explore=True)
            (next_features, next_mask), reward, done, _ = ql_env.step(action)
            q_agent.update(features, action, reward, next_features, next_mask, done)
            features, mask = next_features, next_mask
            ep_r += reward
        ql_eps_trace.append(q_agent.epsilon)
        q_agent.end_episode(ep_r)
    training_traces["q_learning"] = {
        "episode_rewards": list(q_agent.episode_rewards),
        "reward_curve": _rolling_bin(q_agent.episode_rewards),
        "loss_curve": _rolling_bin(q_agent.td_errors, bin_size=40),
        "epsilon_curve": _rolling_bin(ql_eps_trace),
        "summary": q_agent.summary(),
    }

    # 3-5. Deep RL agents (DQN, Double DQN, DQN + PER)
    deep_agents = [
        ("dqn", dqn, seed + 3),
        ("double_dqn", ddqn, seed + 4),
        ("dqn_per", dqn_per, seed + 5),
    ]
    for name, agent, env_seed in deep_agents:
        env = KaryaSetuJobEnv(max_candidates=max_candidates, max_steps=max_steps, seed=env_seed)
        eps_trace: List[float] = []
        ep_q_trace: List[float] = []
        for ep in train_data:
            features, mask = env.reset(worker=ep.worker, candidates=ep.candidates)
            ep_r = 0.0
            step_qs: List[float] = []
            done = False
            while not done:
                scores = agent.score_all(features, mask)
                valid_scores = scores[mask]
                if len(valid_scores):
                    step_qs.append(float(np.max(valid_scores)))
                action = agent.select_action(features, mask, explore=True)
                (next_features, next_mask), reward, done, _ = env.step(action)
                agent.store_transition(features, mask, action, reward, next_features, next_mask, done)
                agent.train_step()
                features, mask = next_features, next_mask
                ep_r += reward
            eps_trace.append(agent.epsilon)
            ep_q_trace.append(float(np.mean(step_qs)) if step_qs else 0.0)
            agent.end_episode(ep_r)

        training_traces[name] = {
            "episode_rewards": list(agent.episode_rewards),
            "reward_curve": _rolling_bin(agent.episode_rewards),
            "loss_curve": _rolling_bin(agent.losses, bin_size=40),
            "epsilon_curve": _rolling_bin(eps_trace),
            "q_value_curve": _rolling_bin(ep_q_trace),
            "mean_q_end": round(float(np.mean(ep_q_trace[-50:])) if ep_q_trace else 0.0, 4),
            "train_steps": agent.train_steps,
            "final_epsilon": round(agent.epsilon, 4),
            "replay_stats": agent.replay.stats(),
        }

    # Save trained checkpoints
    with (checkpoint_dir / "contextual_bandit.json").open("w", encoding="utf-8") as f:
        json.dump(bandit.to_dict(), f, indent=2)
    with (checkpoint_dir / "q_learning.json").open("w", encoding="utf-8") as f:
        json.dump(q_agent.to_dict(), f, indent=2)
    dqn.save(checkpoint_dir / "dqn.pt")
    ddqn.save(checkpoint_dir / "double_dqn.pt")
    dqn_per.save(checkpoint_dir / "dqn_per.pt")

    meta = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "data_source": "simulated_marketplace",
        "disclaimer": (
            "Metrics generated on deterministic synthetic worker/job simulation episodes "
            "using chronological train/val/test splits to evaluate algorithms without risking live worker opportunities."
        ),
        "seed": seed,
        "hyperparameters": {
            "gamma": 0.90,
            "learning_rate_dqn": 1e-3,
            "learning_rate_q_learning": 0.14,
            "batch_size": 64,
            "buffer_capacity": 12000,
            "epsilon_start": 1.0,
            "epsilon_min": 0.05,
            "epsilon_decay": 0.991,
            "target_update_freq": 40,
            "per_alpha": 0.6,
            "per_beta_start": 0.4,
            "max_candidates": max_candidates,
            "max_steps": max_steps,
        },
        "splits": {
            "train_episodes": train_episodes,
            "val_episodes": val_episodes,
            "test_episodes": test_episodes,
        },
        "training_traces": training_traces,
    }
    return {
        "meta": meta,
        "splits": splits,
        "agents": {
            "rule_based": RuleBasedAgent(),
            "contextual_bandit": bandit,
            "q_learning": q_agent,
            "dqn": dqn,
            "double_dqn": ddqn,
            "dqn_per": dqn_per,
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Train Karya-Setu RL Recommendation Agents")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--train-episodes", type=int, default=450)
    parser.add_argument("--val-episodes", type=int, default=100)
    parser.add_argument("--test-episodes", type=int, default=150)
    args = parser.parse_args()

    result = train_all_agents(
        seed=args.seed,
        train_episodes=args.train_episodes,
        val_episodes=args.val_episodes,
        test_episodes=args.test_episodes,
    )
    print("Training complete. Checkpoints saved to:", CHECKPOINTS_DIR)
    for name, trace in result["meta"]["training_traces"].items():
        tail_r = np.mean(trace["episode_rewards"][-50:])
        print(f"  - {name}: last-50 avg reward = {tail_r:.3f}")


if __name__ == "__main__":
    main()
