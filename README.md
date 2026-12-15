# DeadlineSense

A deterministic academic deadline collision detector and study schedule planner built with **FastAPI**, **SQLite**, **HTML/Tailwind CSS**, and **Chart.js**.

## Features
- **Deterministic Priority Scoring:** Ranks incomplete tasks using deadline urgency, user-assigned importance (`1–5`), and estimated effort hours.
- **Deadline Collision Detection:** Automatically flags due dates where total effort exceeds `4.0` hours or `3+` tasks share the same due date, displaying clear collision reasons.
- **Adaptive Study Scheduler:** Distributes upcoming study blocks across available days prior to each deadline while respecting a customizable daily study limit (`3.0h` default, supporting `3+` hours).
- **Focused Visual Analytics:** Tracks effort by due date, daily study plan vs. daily capacity, and workload distribution by subject.

## Tech Stack
- **Backend:** Python, FastAPI, Uvicorn, SQLite (`tasks.db`)
- **Frontend:** HTML5, Tailwind CSS, Vanilla JavaScript, Chart.js

## Project Structure
```text
deadlinesense/
├── main.py              # FastAPI backend, SQLite database & scheduling engine
├── README.md            # Project documentation
└── static/
    ├── index.html       # Sidebar dashboard UI & Chart.js canvases
    └── app.js           # API integration, charts & state management
```

## How to Run Locally

1. **Clone or download the repository:**
   ```bash
   git clone [https://github.com/madhur13agarwal-web/deadlinesense.git](https://github.com/madhur13agarwal-web/deadlinesense.git)
   cd deadlinesense
   ```

2. **Install dependencies:**
   ```bash
   pip install fastapi uvicorn
   ```

3. **Start the FastAPI server:**
   ```bash
   uvicorn main:app --reload
   ```

4. **Open the application:**
   Visit `http://127.0.0.1:8000` in your browser and click **Load Sample Data** to test collision alerts and study scheduling immediately.
