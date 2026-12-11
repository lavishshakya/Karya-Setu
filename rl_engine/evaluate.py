from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from agents.baselines import ContextualBanditAgent, RuleBasedAgent
from agents.double_dqn import DoubleDQNAgent
from agents.dqn import DQNAgent
from agents.q_learning import TabularQLearningAgent
from env.karya_setu_env import KaryaSetuJobEnv
from env.schema import haversine_km, is_job_eligible
from env.simulator import SimulatedEpisodeData
from train import CHECKPOINTS_DIR, REPORTS_DIR, train_all_agents


def _ground_truth_relevance(ep: SimulatedEpisodeData, k: int = 3) -> set[str]:
    """
    Ground-truth relevance heuristic for offline Precision@K / Recall@K benchmark:
    an eligible candidate is relevant if primary skill matches OR (skill overlap >= 0.5 and wage >= 0.9*expected_wage and within 1.25*radius).
    Computed from episode attributes strictly without peeking at simulator RNG noise.
    """
    w = ep.worker
    w_skills = {s.lower() for s in w.skills} | {w.primary_skill.lower()}
    scored: List[tuple[float, str]] = []
    for job in ep.candidates:
        if not is_job_eligible(job):
            continue
        dist = haversine_km(w.lat, w.lng, job.lat, job.lng)
        j_skills = {s.lower() for s in job.skills}
        overlap = len(w_skills & j_skills) / max(1, len(j_skills)) if j_skills else 0.5
        primary_hit = 1.0 if w.primary_skill.lower() == job.category.lower() else 0.0
        wage_ratio = job.wage / max(100.0, w.expected_wage)
        dist_score = max(0.0, 1.0 - dist / max(1.0, w.radius_km * 1.5))
        rel = 0.45 * primary_hit + 0.25 * overlap + 0.15 * min(1.2, wage_ratio) + 0.15 * dist_score
        scored.append((rel, job.job_id))
    scored.sort(reverse=True)
    return {jid for _, jid in scored[:k]}


def evaluate_agent(
    agent,
    episodes: List[SimulatedEpisodeData],
    seed: int = 1000,
    max_candidates: int = 12,
    max_steps: int = 5,
    top_k: int = 3,
) -> Dict:
    env = KaryaSetuJobEnv(max_candidates=max_candidates, max_steps=max_steps, seed=seed)
    impressions = 0
    views = 0
    applications = 0
    acceptances = 0
    completions = 0
    dismissals = 0
    rejections = 0
    ineligible_attempts = 0

    ep_rewards: List[float] = []
    predicted_qs: List[float] = []
    p_at_k_list: List[float] = []
    r_at_k_list: List[float] = []

    for ep in episodes:
        features, mask = env.reset(worker=ep.worker, candidates=ep.candidates)

        # Compute offline Precision@K and Recall@K on initial candidate ranking
        scores = agent.score_all(features, mask)
        valid_indices = np.where(mask)[0]
        ranked_valid = sorted(valid_indices, key=lambda idx: float(scores[idx]), reverse=True)[:top_k]
        top_job_ids = {ep.candidates[idx].job_id for idx in ranked_valid}
        relevant_ids = _ground_truth_relevance(ep, k=top_k)
        hits = len(top_job_ids & relevant_ids)
        p_at_k_list.append(hits / max(1, len(ranked_valid)))
        r_at_k_list.append(hits / max(1, len(relevant_ids)))

        ep_r = 0.0
        done = False
        while not done:
            step_scores = agent.score_all(features, mask)
            valid_step = np.where(mask)[0]
            if len(valid_step):
                predicted_qs.append(float(np.max(step_scores[valid_step])))

            action = agent.select_action(features, mask, explore=False)
            if not is_job_eligible(ep.candidates[action]):
                ineligible_attempts += 1

            (next_features, next_mask), reward, done, info = env.step(action)
            impressions += 1
            views += int(info["viewed"])
            applications += int(info["applied"])
            acceptances += int(info["accepted"])
            completions += int(info["completed"])
            dismissals += int(info["dismissed"])
            rejections += int(info["rejected"])
            ep_r += reward
            features, mask = next_features, next_mask

        ep_rewards.append(ep_r)

    return {
        "episodes": len(episodes),
        "impressions": impressions,
        "ctr": round(views / max(1, impressions), 4),
        "application_conversion": round(applications / max(1, impressions), 4),
        "employer_acceptance_rate": round(acceptances / max(1, applications), 4),
        "job_completion_rate": round(completions / max(1, impressions), 4),
        "completion_given_accept": round(completions / max(1, acceptances), 4),
        "dismissal_rate": round(dismissals / max(1, impressions), 4),
        "rejection_rate": round(rejections / max(1, applications), 4),
        "avg_cumulative_reward": round(float(np.mean(ep_rewards)), 4),
        "std_cumulative_reward": round(float(np.std(ep_rewards)), 4),
        "precision_at_3": round(float(np.mean(p_at_k_list)), 4),
        "recall_at_3": round(float(np.mean(r_at_k_list)), 4),
        "mean_predicted_q": round(float(np.mean(predicted_qs)) if predicted_qs else 0.0, 4),
        "ineligible_recommendations": ineligible_attempts,
    }


def generate_plots(summary: Dict, reports_dir: Path = REPORTS_DIR) -> List[str]:
    reports_dir.mkdir(parents=True, exist_ok=True)
    generated: List[str] = []

    traces = summary["training_traces"]
    eval_test = summary["test_metrics"]
    names = list(eval_test.keys())
    labels = {
        "rule_based": "Rule-Based",
        "contextual_bandit": "Contextual Bandit",
        "q_learning": "Q-Learning",
        "dqn": "Standard DQN",
        "double_dqn": "Double DQN",
        "dqn_per": "DQN + PER",
    }

    # 1. Training reward curves
    fig, ax = plt.subplots(figsize=(9, 4.8))
    for key in ["contextual_bandit", "q_learning", "dqn", "double_dqn", "dqn_per"]:
        curve = traces[key]["reward_curve"]
        ax.plot([p["episode"] for p in curve], [p["value"] for p in curve], marker="o", markersize=3, label=labels[key])
    ax.axhline(eval_test["rule_based"]["avg_cumulative_reward"], linestyle="--", color="#555", label="Rule-Based Test Avg")
    ax.set_title("Simulated Training Cumulative Reward Progression")
    ax.set_xlabel("Episode")
    ax.set_ylabel("Mean Cumulative Episode Reward")
    ax.grid(True, alpha=0.25)
    ax.legend(loc="best", fontsize=8)
    p1 = reports_dir / "training_reward_curves.png"
    fig.tight_layout()
    fig.savefig(p1, dpi=140)
    plt.close(fig)
    generated.append(str(p1))

    # 2. Multi-metric comparison bar chart
    fig, axes = plt.subplots(1, 2, figsize=(11, 4.5))
    x = np.arange(len(names))
    rewards = [eval_test[n]["avg_cumulative_reward"] for n in names]
    axes[0].bar(x, rewards, color=["#64748b", "#0ea5e9", "#f59e0b", "#6366f1", "#10b981", "#ec4899"])
    axes[0].set_xticks(x)
    axes[0].set_xticklabels([labels[n] for n in names], rotation=22, ha="right", fontsize=8)
    axes[0].set_ylabel("Avg Cumulative Reward")
    axes[0].set_title("Held-Out Test Avg Cumulative Reward")
    axes[0].grid(True, axis="y", alpha=0.25)

    width = 0.25
    ctr = [eval_test[n]["ctr"] * 100 for n in names]
    app = [eval_test[n]["application_conversion"] * 100 for n in names]
    comp = [eval_test[n]["job_completion_rate"] * 100 for n in names]
    axes[1].bar(x - width, ctr, width, label="CTR (%)")
    axes[1].bar(x, app, width, label="Apply Conv (%)")
    axes[1].bar(x + width, comp, width, label="Completion (%)")
    axes[1].set_xticks(x)
    axes[1].set_xticklabels([labels[n] for n in names], rotation=22, ha="right", fontsize=8)
    axes[1].set_ylabel("Percentage (%)")
    axes[1].set_title("Funnel Conversion Comparison (Test Split)")
    axes[1].legend(fontsize=8)
    axes[1].grid(True, axis="y", alpha=0.25)

    p2 = reports_dir / "algorithm_comparison_metrics.png"
    fig.tight_layout()
    fig.savefig(p2, dpi=140)
    plt.close(fig)
    generated.append(str(p2))

    # 3. DQN vs Double DQN Q-value estimation & Loss/Epsilon
    fig, axes = plt.subplots(1, 2, figsize=(10.5, 4.3))
    for key in ["dqn", "double_dqn", "dqn_per"]:
        qc = traces[key].get("q_value_curve", [])
        axes[0].plot([p["episode"] for p in qc], [p["value"] for p in qc], label=labels[key])
    axes[0].set_title("DQN vs Double DQN Max Q-Value Estimate")
    axes[0].set_xlabel("Episode")
    axes[0].set_ylabel("Mean Max Q(s, a)")
    axes[0].legend(fontsize=8)
    axes[0].grid(True, alpha=0.25)

    for key in ["dqn", "double_dqn", "dqn_per"]:
        lc = traces[key].get("loss_curve", [])
        axes[1].plot(list(range(len(lc))), [p["value"] for p in lc], label=f"{labels[key]} Loss")
    axes[1].set_title("Training Smooth-L1 TD Loss")
    axes[1].set_xlabel("Update Bin (x40 steps)")
    axes[1].set_ylabel("Loss")
    axes[1].legend(fontsize=8)
    axes[1].grid(True, alpha=0.25)

    p3 = reports_dir / "dqn_vs_double_dqn_analysis.png"
    fig.tight_layout()
    fig.savefig(p3, dpi=140)
    plt.close(fig)
    generated.append(str(p3))

    return generated


def run_full_training_and_evaluation(
    seed: int = 42,
    train_episodes: int = 450,
    val_episodes: int = 100,
    test_episodes: int = 150,
    checkpoint_dir: Path = CHECKPOINTS_DIR,
    reports_dir: Path = REPORTS_DIR,
) -> Dict:
    bundle = train_all_agents(
        seed=seed,
        train_episodes=train_episodes,
        val_episodes=val_episodes,
        test_episodes=test_episodes,
        checkpoint_dir=checkpoint_dir,
    )
    meta = bundle["meta"]
    splits = bundle["splits"]
    agents = bundle["agents"]

    val_metrics: Dict[str, Dict] = {}
    test_metrics: Dict[str, Dict] = {}

    for idx, (name, agent) in enumerate(agents.items()):
        # Same deterministic environment seed across algorithms so test conditions match identically
        val_metrics[name] = evaluate_agent(agent, splits["val"], seed=seed + 5000)
        test_metrics[name] = evaluate_agent(agent, splits["test"], seed=seed + 9000)

    summary = {
        **meta,
        "val_metrics": val_metrics,
        "test_metrics": test_metrics,
        "replay_comparison": {
            "uniform_dqn": {
                "buffer": agents["dqn"].replay.stats(),
                "test_avg_reward": test_metrics["dqn"]["avg_cumulative_reward"],
                "test_completion_rate": test_metrics["dqn"]["job_completion_rate"],
            },
            "prioritized_dqn": {
                "buffer": agents["dqn_per"].replay.stats(),
                "test_avg_reward": test_metrics["dqn_per"]["avg_cumulative_reward"],
                "test_completion_rate": test_metrics["dqn_per"]["job_completion_rate"],
            },
        },
        "dqn_vs_double_dqn": {
            "dqn_mean_q": test_metrics["dqn"]["mean_predicted_q"],
            "double_dqn_mean_q": test_metrics["double_dqn"]["mean_predicted_q"],
            "overestimation_gap": round(
                test_metrics["dqn"]["mean_predicted_q"] - test_metrics["double_dqn"]["mean_predicted_q"],
                4,
            ),
            "dqn_test_reward": test_metrics["dqn"]["avg_cumulative_reward"],
            "double_dqn_test_reward": test_metrics["double_dqn"]["avg_cumulative_reward"],
        },
    }

    plots = generate_plots(summary, reports_dir=reports_dir)
    summary["plots"] = [Path(p).name for p in plots]

    # Drop long raw per-episode list after curves are binned so JSON remains compact for API serving
    for trace in summary["training_traces"].values():
        trace["total_episodes"] = len(trace.get("episode_rewards", []))
        trace.pop("episode_rewards", None)

    reports_dir.mkdir(parents=True, exist_ok=True)
    report_path = reports_dir / "evaluation_summary.json"
    with report_path.open("w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate Karya-Setu RL Recommendation Models")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--train-episodes", type=int, default=450)
    parser.add_argument("--val-episodes", type=int, default=100)
    parser.add_argument("--test-episodes", type=int, default=150)
    args = parser.parse_args()

    summary = run_full_training_and_evaluation(
        seed=args.seed,
        train_episodes=args.train_episodes,
        val_episodes=args.val_episodes,
        test_episodes=args.test_episodes,
    )
    print("Evaluation summary written to:", REPORTS_DIR / "evaluation_summary.json")
    print("\nTest Split Benchmark Results (Simulated Marketplace):")
    for name, m in summary["test_metrics"].items():
        print(
            f"  {name:18s} | AvgReward={m['avg_cumulative_reward']:6.2f} | "
            f"CTR={m['ctr']:.3f} | Apply={m['application_conversion']:.3f} | "
            f"Complete={m['job_completion_rate']:.3f} | P@3={m['precision_at_3']:.3f} | "
            f"MeanQ={m['mean_predicted_q']:.2f}"
        )


if __name__ == "__main__":
    main()
