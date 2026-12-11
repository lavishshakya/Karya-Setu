import numpy as np

from agents.baselines import ContextualBanditAgent, RuleBasedAgent
from env.karya_setu_env import KaryaSetuJobEnv
from env.reward import REWARD_TABLE, RewardTracker
from env.schema import JobCandidate, SessionContext, WorkerContext, is_job_eligible
from env.simulator import generate_chronological_splits
from env.state_encoder import FEATURE_DIM, encode_candidate_set, encode_pair


def test_reward_tracker_prevents_double_counting_and_conflicts():
    tracker = RewardTracker()
    assert tracker.credit_event("w1", "j1", "impression") == 0.0
    assert tracker.credit_event("w1", "j1", "viewed") == REWARD_TABLE["viewed"]
    # Second view should not award again
    assert tracker.credit_event("w1", "j1", "viewed") == 0.0
    assert tracker.credit_event("w1", "j1", "applied") == REWARD_TABLE["applied"]
    assert tracker.credit_event("w1", "j1", "applied") == 0.0
    assert tracker.credit_event("w1", "j1", "accepted") == REWARD_TABLE["accepted"]
    # Rejected after accepted is blocked
    assert tracker.credit_event("w1", "j1", "rejected") == 0.0
    assert tracker.credit_event("w1", "j1", "completed") == REWARD_TABLE["completed"]
    assert tracker.credit_event("w1", "j1", "completed") == 0.0
    # Rejected after completed is also blocked
    assert tracker.credit_event("w1", "j2", "completed") == REWARD_TABLE["completed"]
    assert tracker.credit_event("w1", "j2", "rejected") == 0.0
    # Rejected blocks both accepted and completed
    assert tracker.credit_event("w1", "j3", "rejected") == REWARD_TABLE["rejected"]
    assert tracker.credit_event("w1", "j3", "accepted") == 0.0
    assert tracker.credit_event("w1", "j3", "completed") == 0.0


def test_action_mask_blocks_closed_full_and_high_fraud_jobs():
    worker = WorkerContext(worker_id="w1", primary_skill="Mason", skills=["brickwork"])
    jobs = [
        JobCandidate(job_id="closed-j", title="Mason", category="Mason", status="closed"),
        JobCandidate(job_id="full-j", title="Mason", category="Mason", workers_needed=2, hired=2),
        JobCandidate(job_id="fraud-j", title="Mason", category="Mason", fraud_level="high"),
        JobCandidate(job_id="applied-j", title="Mason", category="Mason"),
        JobCandidate(job_id="valid-j", title="Mason", category="Mason"),
    ]
    sess = SessionContext(applied_job_ids={"applied-j"})
    features, mask = encode_candidate_set(worker, jobs, sess, max_candidates=8)
    assert features.shape == (8, FEATURE_DIM)
    assert mask.tolist()[:5] == [False, False, False, False, True]
    assert not any(mask[5:])
    assert is_job_eligible(jobs[4], sess.applied_job_ids)


def test_state_encoder_bounds_and_env_transitions():
    env = KaryaSetuJobEnv(max_candidates=10, max_steps=4, seed=42)
    features, mask = env.reset()
    assert features.shape == (10, FEATURE_DIM)
    assert mask.any()
    assert np.all(np.isfinite(features))

    valid_idx = int(np.where(mask)[0][0])
    (_, next_mask), reward, done, info = env.step(valid_idx)
    assert isinstance(reward, float)
    assert not bool(next_mask[valid_idx])  # chosen job removed from pool
    assert "events" in info
    assert isinstance(done, bool)


def test_chronological_splits_have_no_worker_or_job_leakage():
    splits = generate_chronological_splits(seed=7, train_episodes=20, val_episodes=10, test_episodes=10)
    train_workers = {ep.worker.worker_id for ep in splits["train"]}
    val_workers = {ep.worker.worker_id for ep in splits["val"]}
    test_workers = {ep.worker.worker_id for ep in splits["test"]}
    assert train_workers.isdisjoint(val_workers)
    assert train_workers.isdisjoint(test_workers)
    assert val_workers.isdisjoint(test_workers)

    train_jobs = {j.job_id for ep in splits["train"] for j in ep.candidates}
    test_jobs = {j.job_id for ep in splits["test"] for j in ep.candidates}
    assert train_jobs.isdisjoint(test_jobs)


def test_rule_based_and_contextual_bandit_respect_mask():
    worker = WorkerContext(worker_id="w1", primary_skill="Electrician", skills=["wiring"])
    jobs = [
        JobCandidate(job_id="j0", title="Bad", category="Electrician", wage=1500, status="closed"),
        JobCandidate(job_id="j1", title="Wiring Fix", category="Electrician", skills=["wiring"], wage=750),
    ]
    features, mask = encode_candidate_set(worker, jobs, max_candidates=4)
    rb = RuleBasedAgent()
    cb = ContextualBanditAgent()
    assert rb.select_action(features, mask) == 1
    assert cb.select_action(features, mask) == 1
    td = cb.update(features, 1, 5.0)
    assert td >= 0.0
    vec = encode_pair(worker, jobs[1])
    assert vec.shape == (FEATURE_DIM,)
