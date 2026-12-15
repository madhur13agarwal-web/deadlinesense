from collections import defaultdict
from datetime import date, timedelta
import sqlite3
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

DB_PATH = "tasks.db"
OVERLOAD_EFFORT_THRESHOLD = 4.0
OVERLOAD_TASK_COUNT_THRESHOLD = 3
MAX_DAILY_STUDY_HOURS = 3.0

app = FastAPI(title="DeadlineSense API", version="1.1.0")

# Enable CORS so a frontend app on any origin can call this API during development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def validate_due_date_str(due_date: str) -> None:
    try:
        date.fromisoformat(due_date)
    except ValueError:
        raise HTTPException(
            status_code=422,
            detail=f"Calendar date '{due_date}' is not valid",
        )


def compute_priority_score(
    days_until_due: int, importance: int, effort_hours: float
) -> float:
    # Overdue (days_until_due <= 0) or near-deadline tasks get higher urgency;
    # higher importance increases score; heavy effort adds a smaller nudge.
    urgency = 14.0 / max(days_until_due + 1, 1)
    if days_until_due < 0:
        urgency += abs(days_until_due) * 2.0
    score = (urgency * 10.0) + (importance * 12.0) + (effort_hours * 1.5)
    return round(score, 2)


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with get_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                subject TEXT NOT NULL,
                due_date TEXT NOT NULL,
                importance INTEGER NOT NULL CHECK (importance BETWEEN 1 AND 5),
                effort_hours REAL NOT NULL CHECK (effort_hours > 0),
                completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1))
            )
            """
        )
        conn.commit()


@app.on_event("startup")
def on_startup() -> None:
    init_db()


class TaskCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    subject: str = Field(..., min_length=1, max_length=100)
    due_date: str = Field(..., pattern=r"^\d{4}-\d{2}-\d{2}$")
    importance: int = Field(..., ge=1, le=5)
    effort_hours: float = Field(..., gt=0)
    completed: bool = False


class TaskCompleteUpdate(BaseModel):
    completed: bool = True


class TaskResponse(BaseModel):
    id: int
    title: str
    subject: str
    due_date: str
    importance: int
    effort_hours: float
    completed: bool


class PrioritizedTask(TaskResponse):
    days_until_due: int
    priority_score: float


class DueDateGroup(BaseModel):
    due_date: str
    task_count: int
    total_effort_hours: float
    overloaded_day: bool
    collision_reasons: list[str]
    tasks: list[TaskResponse]


class StudyBlock(BaseModel):
    task_id: int
    title: str
    subject: str
    due_date: str
    planned_hours: float
    importance: int


class StudyPlanDay(BaseModel):
    date: str
    total_planned_hours: float
    block_count: int
    blocks: list[StudyBlock]


class StudyPlanResponse(BaseModel):
    max_daily_hours: float
    days: list[StudyPlanDay]
    unscheduled_overflow_hours: float


class CollisionRules(BaseModel):
    effort_threshold_hours: float
    task_count_threshold: int
    default_daily_study_hours: float


class AnalysisResponse(BaseModel):
    collision_rules: CollisionRules
    prioritized_incomplete_tasks: list[PrioritizedTask]
    grouped_by_due_date: list[DueDateGroup]
    overloaded_dates: list[str]
    study_plan: StudyPlanResponse


def row_to_task(row: sqlite3.Row) -> TaskResponse:
    return TaskResponse(
        id=row["id"],
        title=row["title"],
        subject=row["subject"],
        due_date=row["due_date"],
        importance=row["importance"],
        effort_hours=row["effort_hours"],
        completed=bool(row["completed"]),
    )


def generate_study_plan(
    tasks: list[TaskResponse],
    today: date,
    max_daily_hours: float = MAX_DAILY_STUDY_HOURS,
) -> StudyPlanResponse:
    # Filter to upcoming incomplete tasks (due on or after today) and process
    # tightest deadlines first, then highest importance.
    upcoming = [
        t
        for t in tasks
        if not t.completed and date.fromisoformat(t.due_date) >= today
    ]
    upcoming.sort(key=lambda t: (t.due_date, -t.importance, t.id))

    daily_load: dict[date, float] = defaultdict(float)
    daily_blocks: dict[date, list[StudyBlock]] = defaultdict(list)
    unscheduled_hours = 0.0

    for task in upcoming:
        due = date.fromisoformat(task.due_date)
        remaining_hours = float(task.effort_hours)

        # Candidate days run from due date backward to today so work is smoothed
        # earlier without spilling past the task deadline.
        total_days = (due - today).days + 1
        candidate_days = [due - timedelta(days=offset) for offset in range(total_days)]

        # Pick the lightest-loaded days first while respecting the daily cap.
        for day in sorted(candidate_days, key=lambda d: (daily_load[d], d)):
            if remaining_hours <= 1e-9:
                break
            available_capacity = max_daily_hours - daily_load[day]
            if available_capacity <= 1e-9:
                continue

            allocated = round(min(remaining_hours, available_capacity), 2)
            if allocated <= 0:
                continue

            daily_load[day] = round(daily_load[day] + allocated, 2)
            remaining_hours = round(remaining_hours - allocated, 2)
            daily_blocks[day].append(
                StudyBlock(
                    task_id=task.id,
                    title=task.title,
                    subject=task.subject,
                    due_date=task.due_date,
                    planned_hours=allocated,
                    importance=task.importance,
                )
            )

        if remaining_hours > 1e-9:
            unscheduled_hours = round(unscheduled_hours + remaining_hours, 2)

    plan_days: list[StudyPlanDay] = []
    for day in sorted(daily_blocks.keys()):
        blocks = sorted(daily_blocks[day], key=lambda b: (b.due_date, -b.importance, b.task_id))
        plan_days.append(
            StudyPlanDay(
                date=day.isoformat(),
                total_planned_hours=round(sum(b.planned_hours for b in blocks), 2),
                block_count=len(blocks),
                blocks=blocks,
            )
        )

    return StudyPlanResponse(
        max_daily_hours=max_daily_hours,
        days=plan_days,
        unscheduled_overflow_hours=unscheduled_hours,
    )


@app.get("/tasks", response_model=list[TaskResponse])
def list_tasks(
    subject: Optional[str] = Query(default=None),
    completed: Optional[bool] = Query(default=None),
    sort_by: Literal["id", "due_date", "importance", "effort_hours"] = Query(default="id"),
) -> list[TaskResponse]:
    query = "SELECT id, title, subject, due_date, importance, effort_hours, completed FROM tasks"
    conditions: list[str] = []
    params: list[object] = []

    if subject is not None:
        conditions.append("LOWER(subject) = LOWER(?)")
        params.append(subject)

    if completed is not None:
        conditions.append("completed = ?")
        params.append(1 if completed else 0)

    if conditions:
        query += " WHERE " + " AND ".join(conditions)

    query += f" ORDER BY {sort_by} ASC, id ASC"

    with get_connection() as conn:
        rows = conn.execute(query, params).fetchall()

    return [row_to_task(row) for row in rows]


@app.get("/analysis", response_model=AnalysisResponse)
def analyze_tasks(
    include_completed_in_groups: bool = Query(default=True),
    max_daily_hours: float = Query(default=MAX_DAILY_STUDY_HOURS, gt=0.0, le=24.0),
) -> AnalysisResponse:
    today = date.today()

    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, title, subject, due_date, importance, effort_hours, completed
            FROM tasks
            ORDER BY due_date ASC, id ASC
            """
        ).fetchall()

    all_tasks = [row_to_task(row) for row in rows]

    prioritized: list[PrioritizedTask] = []
    grouped_map: dict[str, list[TaskResponse]] = defaultdict(list)

    for task in all_tasks:
        parsed_due = date.fromisoformat(task.due_date)
        days_until_due = (parsed_due - today).days

        if not task.completed:
            score = compute_priority_score(
                days_until_due=days_until_due,
                importance=task.importance,
                effort_hours=task.effort_hours,
            )
            prioritized.append(
                PrioritizedTask(
                    **task.model_dump(),
                    days_until_due=days_until_due,
                    priority_score=score,
                )
            )

        if include_completed_in_groups or not task.completed:
            grouped_map[task.due_date].append(task)

    prioritized.sort(key=lambda item: (-item.priority_score, item.days_until_due, item.id))

    grouped_list: list[DueDateGroup] = []
    overloaded_dates: list[str] = []

    for due_str in sorted(grouped_map.keys()):
        day_tasks = grouped_map[due_str]
        task_count = len(day_tasks)
        total_effort = round(sum(t.effort_hours for t in day_tasks), 2)

        reasons: list[str] = []
        if total_effort > OVERLOAD_EFFORT_THRESHOLD:
            reasons.append(
                f"Total effort {total_effort}h > {OVERLOAD_EFFORT_THRESHOLD}h limit"
            )
        if task_count >= OVERLOAD_TASK_COUNT_THRESHOLD:
            reasons.append(
                f"{task_count} tasks due >= {OVERLOAD_TASK_COUNT_THRESHOLD} task collision limit"
            )

        is_overloaded = len(reasons) > 0
        if is_overloaded:
            overloaded_dates.append(due_str)

        grouped_list.append(
            DueDateGroup(
                due_date=due_str,
                task_count=task_count,
                total_effort_hours=total_effort,
                overloaded_day=is_overloaded,
                collision_reasons=reasons,
                tasks=day_tasks,
            )
        )

    study_plan = generate_study_plan(
        tasks=all_tasks,
        today=today,
        max_daily_hours=max_daily_hours,
    )

    return AnalysisResponse(
        collision_rules=CollisionRules(
            effort_threshold_hours=OVERLOAD_EFFORT_THRESHOLD,
            task_count_threshold=OVERLOAD_TASK_COUNT_THRESHOLD,
            default_daily_study_hours=MAX_DAILY_STUDY_HOURS,
        ),
        prioritized_incomplete_tasks=prioritized,
        grouped_by_due_date=grouped_list,
        overloaded_dates=overloaded_dates,
        study_plan=study_plan,
    )


@app.post("/tasks", response_model=TaskResponse, status_code=status.HTTP_201_CREATED)
def create_task(task: TaskCreate) -> TaskResponse:
    validate_due_date_str(task.due_date)

    with get_connection() as conn:
        cursor = conn.execute(
            """
            INSERT INTO tasks (title, subject, due_date, importance, effort_hours, completed)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                task.title.strip(),
                task.subject.strip(),
                task.due_date,
                task.importance,
                task.effort_hours,
                1 if task.completed else 0,
            ),
        )
        conn.commit()
        task_id = cursor.lastrowid
        row = conn.execute(
            """
            SELECT id, title, subject, due_date, importance, effort_hours, completed
            FROM tasks WHERE id = ?
            """,
            (task_id,),
        ).fetchone()

    if row is None:
        raise HTTPException(status_code=500, detail="Failed to retrieve created task")

    return row_to_task(row)


@app.patch("/tasks/{task_id}/complete", response_model=TaskResponse)
def set_task_completed(task_id: int, payload: TaskCompleteUpdate) -> TaskResponse:
    with get_connection() as conn:
        existing = conn.execute("SELECT id FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if existing is None:
            raise HTTPException(status_code=404, detail=f"Task {task_id} not found")

        conn.execute(
            "UPDATE tasks SET completed = ? WHERE id = ?",
            (1 if payload.completed else 0, task_id),
        )
        conn.commit()

        row = conn.execute(
            """
            SELECT id, title, subject, due_date, importance, effort_hours, completed
            FROM tasks WHERE id = ?
            """,
            (task_id,),
        ).fetchone()

    return row_to_task(row)


@app.delete("/tasks/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task(task_id: int) -> None:
    with get_connection() as conn:
        cursor = conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        conn.commit()

    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail=f"Task {task_id} not found")


app.mount("/static", StaticFiles(directory="static"), name="static")


@app.get("/")
def serve_home() -> FileResponse:
    return FileResponse("static/index.html")