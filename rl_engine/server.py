from __future__ import annotations

import json
import shutil
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from agents.baselines import ContextualBanditAgent, RuleBasedAgent
from agents.double_dqn import DoubleDQNAgent
from agents.dqn import DQNAgent
from agents.q_learning import TabularQLearningAgent
from env.reward import REWARD_TABLE
from env.schema import JobCandidate, SessionContext, WorkerContext
from env.state_encoder import FEATURE_DIM, FEATURE_NAMES, compute_distance_km, encode_candidate_set
from evaluate import run_full_training_and_evaluation
from train import CHECKPOINTS_DIR, REPORTS_DIR


class WorkerPayload(BaseModel):
    worker_id: str = "worker"
    primary_skill: str = "Mason"
    skills: List[str] = Field(default_factory=list)
    experience: float = 0.0
    expected_wage: float = 600.0
    shift_pref: str = "flexible"
    radius_km: float = 15.0
    lat: float = 26.9124
    lng: float = 75.7873
    rating: float = 4.5
    jobs_done: int = 0
    hist_accept_rate: float = 0.5
    hist_completion_rate: float = 0.5
    category_affinity: Dict[str, float] = Field(default_factory=dict)


class CandidatePayload(BaseModel):
    job_id: str
    title: str
    category: str = "Other"
    job_type: str = "daily"
    skills: List[str] = Field(default_factory=list)
    experience_years: float = 0.0
    wage: float = 600.0
    shift: str = "day"
    lat: float = 26.9124
    lng: float = 75.7873
    employer_verified: bool = True
    employer_rating: float = 4.5
    workers_needed: int = 1
    hired: int = 0
    status: str = "active"
    fraud_level: str = "low"
    urgent: bool = False
    distance_km: Optional[float] = None


class SessionPayload(BaseModel):
    step_index: int = 0
    max_steps: int = 5
    applied_job_ids: List[str] = Field(default_factory=list)
    viewed_job_ids: List[str] = Field(default_factory=list)
    dismissed_job_ids: List[str] = Field(default_factory=list)
    category_dismissals: Dict[str, int] = Field(default_factory=dict)
    category_positive: Dict[str, int] = Field(default_factory=dict)


class RecommendRequest(BaseModel):
    worker: WorkerPayload
    candidates: List[CandidatePayload]
    session: SessionPayload = Field(default_factory=SessionPayload)
    model_name: str = "double_dqn"
    top_k: int = 20


class TrainRequest(BaseModel):
    seed: int = 42
    train_episodes: int = 450
    val_episodes: int = 100
    test_episodes: int = 150


class ModelRegistry:
    def __init__(self, checkpoint_dir: Path = CHECKPOINTS_DIR, reports_dir: Path = REPORTS_DIR) -> None:
        self.checkpoint_dir = checkpoint_dir
        self.reports_dir = reports_dir
        self.agents: Dict[str, Any] = {"rule_based": RuleBasedAgent()}
        self.summary: Optional[Dict] = None
        self.inference_calls: int = 0
        self.reload()

    def reload(self) -> None:
        new_agents: Dict[str, Any] = {"rule_based": RuleBasedAgent()}
        cb_path = self.checkpoint_dir / "contextual_bandit.json"
        if cb_path.exists():
            with cb_path.open("r", encoding="utf-8") as f:
                new_agents["contextual_bandit"] = ContextualBanditAgent.from_dict(json.load(f))

        ql_path = self.checkpoint_dir / "q_learning.json"
        if ql_path.exists():
            with ql_path.open("r", encoding="utf-8") as f:
                new_agents["q_learning"] = TabularQLearningAgent.from_dict(json.load(f))

        for name, cls in [("dqn", DQNAgent), ("double_dqn", DoubleDQNAgent), ("dqn_per", DQNAgent)]:
            pt_path = self.checkpoint_dir / f"{name}.pt"
            if pt_path.exists():
                new_agents[name] = cls.load(pt_path, device="cpu")

        new_summary: Optional[Dict] = None
        summary_path = self.reports_dir / "evaluation_summary.json"
        if summary_path.exists():
            with summary_path.open("r", encoding="utf-8") as f:
                new_summary = json.load(f)

        # Atomic reference swap so concurrent /recommend requests never observe empty/half-loaded registry
        self.agents = new_agents
        self.summary = new_summary

    @property
    def rl_ready(self) -> bool:
        return any(k in self.agents for k in ("double_dqn", "dqn", "dqn_per", "q_learning"))


registry = ModelRegistry()
_train_lock = threading.Lock()
app = FastAPI(title="Karya-Setu RL Recommendation Engine", version="1.0.0")


def _to_domain(req: RecommendRequest):
    worker = WorkerContext(**req.worker.model_dump())
    candidates = [JobCandidate(**c.model_dump()) for c in req.candidates]
    s = req.session
    session = SessionContext(
        step_index=s.step_index,
        max_steps=s.max_steps,
        applied_job_ids=set(s.applied_job_ids),
        viewed_job_ids=set(s.viewed_job_ids),
        dismissed_job_ids=set(s.dismissed_job_ids),
        category_dismissals=dict(s.category_dismissals),
        category_positive=dict(s.category_positive),
    )
    return worker, candidates, session


def _explain_candidate(f: np.ndarray, worker: WorkerContext, job: JobCandidate) -> List[str]:
    reasons: List[str] = []
    if f[1] >= 0.5:
        reasons.append(f"Primary trade match ({worker.primary_skill})")
    if f[0] >= 0.5:
        reasons.append("Strong skill alignment")
    dist = compute_distance_km(worker, job)
    if dist <= worker.radius_km:
        reasons.append(f"{dist:.1f} km away (within preferred radius)")
    if job.wage >= worker.expected_wage:
        reasons.append(f"Meets expected wage (Rs {int(job.wage)})")
    if f[8] >= 0.5:
        reasons.append(f"Matches {job.shift} shift preference")
    if job.employer_verified:
        reasons.append("Verified employer")
    if f[20] > 0.0:
        reasons.append("Adjusted for prior dismissals in this category")
    return reasons[:3] or ["Ranked by RL expected outcome value"]


def _normalize_q_scores(raw_scores: np.ndarray, mask: np.ndarray) -> np.ndarray:
    norm = np.zeros_like(raw_scores, dtype=np.float32)
    valid = np.where(mask)[0]
    if len(valid) == 0:
        return norm
    vals = raw_scores[valid]
    lo = float(np.min(vals))
    hi = float(np.max(vals))
    if hi - lo < 1e-6:
        norm[valid] = 75.0
    else:
        norm[valid] = 45.0 + 54.0 * ((vals - lo) / (hi - lo))
    return norm


@app.get("/health")
def health():
    return {
        "status": "ok",
        "rl_ready": registry.rl_ready,
        "available_models": list(registry.agents.keys()),
        "inference_calls": registry.inference_calls,
    }


@app.post("/recommend")
def recommend(req: RecommendRequest):
    if not req.candidates:
        return {"policy": req.model_name, "rl_ready": registry.rl_ready, "recommendations": []}

    worker, candidates, session = _to_domain(req)
    features, mask = encode_candidate_set(
        worker, candidates, session, max_candidates=len(candidates)
    )

    chosen_model = req.model_name
    if chosen_model not in registry.agents:
        chosen_model = "double_dqn" if "double_dqn" in registry.agents else "rule_based"

    agent = registry.agents[chosen_model]
    raw_scores = agent.score_all(features, mask)
    rb_scores = registry.agents["rule_based"].score_all(features, mask)
    norm_scores = _normalize_q_scores(raw_scores, mask)

    valid = np.where(mask)[0]
    ranked = sorted(valid, key=lambda idx: float(raw_scores[idx]), reverse=True)[: req.top_k]

    registry.inference_calls += 1
    recs = []
    for rank, idx in enumerate(ranked, start=1):
        job = candidates[idx]
        recs.append(
            {
                "job_id": job.job_id,
                "rank": rank,
                "q_value": round(float(raw_scores[idx]), 4),
                "rl_score": int(round(float(norm_scores[idx]))),
                "rule_score": int(round(max(0.0, float(rb_scores[idx])) * 100)),
                "explanations": _explain_candidate(features[idx], worker, job),
                "distance_km": round(compute_distance_km(worker, job), 1),
            }
        )

    return {
        "policy": chosen_model,
        "rl_ready": registry.rl_ready,
        "eligible_count": int(np.sum(mask)),
        "filtered_out_count": int(len(candidates) - np.sum(mask)),
        "recommendations": recs,
    }


@app.post("/demo/compare")
def demo_compare(req: RecommendRequest):
    if not req.candidates:
        return {"comparisons": {}}

    worker, candidates, session = _to_domain(req)
    features, mask = encode_candidate_set(
        worker, candidates, session, max_candidates=len(candidates)
    )
    valid = np.where(mask)[0]

    comparisons: Dict[str, List[Dict]] = {}
    for model_name, agent in registry.agents.items():
        raw_scores = agent.score_all(features, mask)
        norm_scores = _normalize_q_scores(raw_scores, mask)
        ranked = sorted(valid, key=lambda idx: float(raw_scores[idx]), reverse=True)[: req.top_k]
        comparisons[model_name] = [
            {
                "rank": rank,
                "job_id": candidates[idx].job_id,
                "title": candidates[idx].title,
                "category": candidates[idx].category,
                "wage": candidates[idx].wage,
                "q_value": round(float(raw_scores[idx]), 4),
                "normalized_score": int(round(float(norm_scores[idx]))),
                "explanations": _explain_candidate(features[idx], worker, candidates[idx]),
            }
            for rank, idx in enumerate(ranked, start=1)
        ]

    return {
        "worker_id": worker.worker_id,
        "eligible_count": int(np.sum(mask)),
        "comparisons": comparisons,
    }


@app.get("/metrics")
def get_metrics():
    return {
        "rl_ready": registry.rl_ready,
        "available_models": list(registry.agents.keys()),
        "inference_calls": registry.inference_calls,
        "environment_spec": {
            "agent": "KaryaSetu Adaptive Job Recommendation Agent",
            "environment": "KaryaSetuJobEnv (MDP with dynamic eligible candidate masking)",
            "state_dim": FEATURE_DIM,
            "state_features": list(FEATURE_NAMES),
            "action_space": "Dynamic eligible candidate slot selection (masked ineligible/closed/full/high-fraud)",
            "rewards": REWARD_TABLE,
            "mdp_vs_bandit_note": (
                "LinUCB Contextual Bandit assumes gamma=0 one-step reward, whereas Q-Learning, DQN, "
                "Double DQN, and DQN+PER optimize discounted sequential session return (gamma=0.90) "
                "tracking category fatigue and delayed acceptance/completion credit."
            ),
        },
        "evaluation": registry.summary,
    }


@app.post("/train")
def trigger_training(req: TrainRequest):
    if req.train_episodes < 50 or req.train_episodes > 2000:
        raise HTTPException(status_code=400, detail="train_episodes must be between 50 and 2000")
    if not _train_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="RL retraining already in progress")

    staging_ckpt = registry.checkpoint_dir / "_staging"
    staging_reports = registry.reports_dir / "_staging"
    try:
        summary = run_full_training_and_evaluation(
            seed=req.seed,
            train_episodes=req.train_episodes,
            val_episodes=req.val_episodes,
            test_episodes=req.test_episodes,
            checkpoint_dir=staging_ckpt,
            reports_dir=staging_reports,
        )
        registry.checkpoint_dir.mkdir(parents=True, exist_ok=True)
        registry.reports_dir.mkdir(parents=True, exist_ok=True)
        for src in staging_ckpt.iterdir():
            if src.is_file():
                shutil.move(str(src), str(registry.checkpoint_dir / src.name))
        for src in staging_reports.iterdir():
            if src.is_file():
                shutil.move(str(src), str(registry.reports_dir / src.name))
        registry.reload()
        return {
            "status": "trained",
            "available_models": list(registry.agents.keys()),
            "test_metrics": summary["test_metrics"],
        }
    finally:
        shutil.rmtree(staging_ckpt, ignore_errors=True)
        shutil.rmtree(staging_reports, ignore_errors=True)
        _train_lock.release()


@app.get("/reports/{filename}")
def get_report_image(filename: str):
    safe_name = Path(filename).name
    target = registry.reports_dir / safe_name
    if not target.exists():
        raise HTTPException(status_code=404, detail="Report artifact not found")
    return FileResponse(target)
