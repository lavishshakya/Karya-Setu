from fastapi.testclient import TestClient

from server import app


def test_fastapi_health_metrics_recommend_and_compare():
    client = TestClient(app)

    h = client.get("/health")
    assert h.status_code == 200
    assert h.json()["status"] == "ok"

    m = client.get("/metrics")
    assert m.status_code == 200
    m_data = m.json()
    assert m_data["environment_spec"]["state_dim"] == 24
    assert m_data["environment_spec"]["rewards"]["completed"] == 20.0

    payload = {
        "worker": {
            "worker_id": "w-test",
            "primary_skill": "Plumber",
            "skills": ["pipe fitting", "leak repair"],
            "experience": 3.0,
            "expected_wage": 650,
            "radius_km": 15,
        },
        "candidates": [
            {
                "job_id": "j-closed",
                "title": "Closed Pipe Job",
                "category": "Plumber",
                "status": "closed",
                "wage": 1200,
            },
            {
                "job_id": "j-valid-1",
                "title": "Pipe Fitting Work",
                "category": "Plumber",
                "skills": ["pipe fitting"],
                "wage": 750,
                "status": "active",
            },
            {
                "job_id": "j-valid-2",
                "title": "General Helper",
                "category": "Helper",
                "skills": ["loading"],
                "wage": 500,
                "status": "active",
            },
        ],
        "model_name": "double_dqn",
        "top_k": 5,
    }

    r = client.post("/recommend", json=payload)
    assert r.status_code == 200
    data = r.json()
    ids = [item["job_id"] for item in data["recommendations"]]
    assert "j-closed" not in ids
    assert "j-valid-1" in ids
    assert data["eligible_count"] == 2
    assert data["filtered_out_count"] == 1

    cmp_res = client.post("/demo/compare", json=payload)
    assert cmp_res.status_code == 200
    assert "rule_based" in cmp_res.json()["comparisons"]
