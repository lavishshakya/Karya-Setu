# Karya-Setu Adaptive Job Recommendation System (Reinforcement Learning)

## 1. Architecture Separation
- **Frontend (`client/`, React + Vite)**: Worker recommendations UI (`Dashboard.jsx`, `FindJobs.jsx`, `JobCard.jsx`) + Admin RL Academic Demonstration Dashboard (`/admin/rl` in `RLDemo.jsx`).
- **Node Backend (`backend/`, Express + MongoDB)**: Existing domain business logic, hard eligibility enforcement, deduplicated `RecommendationEvent` persistence, and HTTP proxy (`rlService.js`) with graceful fallback to rule-based `scoreJobForWorker` whenever the Python RL service is offline/untrained.
- **Python RL Engine (`rl_engine/`, PyTorch + FastAPI)**: Offline training, reproducible marketplace simulator (`seed=42`), Q-Learning, DQN, Double DQN, Uniform & Prioritized Experience Replay, evaluation report/plots, and HTTP inference API (`server.py`).

## 2. Running the Full Stack Locally

### Step A: Start Python RL Service (`port 8001`)
```powershell
cd rl_engine
.\.venv\Scripts\python.exe -m uvicorn server:app --host 127.0.0.1 --port 8001
```
Optional — re-run reproducible offline training & generate updated evaluation report/plots:
```powershell
cd rl_engine
.\.venv\Scripts\python.exe evaluate.py --seed 42 --train-episodes 450 --val-episodes 100 --test-episodes 150
```

### Step B: Start Node.js Express Backend (`port 5000`)
Set `RL_SERVICE_URL=http://127.0.0.1:8001` in `backend/.env` (default in dev mode), then:
```powershell
cd backend
npm run dev
```

### Step C: Start React Vite Client (`port 5173`)
```powershell
cd client
npm run dev
```
Navigate to `/admin/rl` logged in as an **Admin** user to inspect MDP definitions, learning curves, DQN vs Double DQN Q-value analysis, PER statistics, and run live interactive comparisons.
